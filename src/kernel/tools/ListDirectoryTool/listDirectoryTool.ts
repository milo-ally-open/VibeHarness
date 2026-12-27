import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  createNumericToolProgram,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { readdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { estimateTextTokens } from "../../context/Window/tokenBudget.js";
import {
  resolveFolderDirectoryScopes,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_LIST_ENTRIES = 500;
const MAX_LIST_TOKENS = 900;
const IGNORED_ENTRIES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".vibeharness",
  "node_modules",
  "dist",
  "build",
  "out",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  ".next",
  ".turbo",
  ".cache",
]);

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({
  path: z.string().trim().min(1).optional(),
  folder: z.string().trim().min(1).optional(),
});

export const listDirectory = definePlugin({
  name: "@vibeharness/agent.list-directory",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const workspaceRoot = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const entryLimitProgram = createNumericToolProgram({
    toolId: "list_dir",
    operation: "set_entry_limit",
    setting: "maxEntries",
    initialValue: MAX_LIST_ENTRIES,
    minimum: 1,
    maximum: MAX_LIST_ENTRIES,
    constraints: [
      "The entry limit must be between 1 and 500 entries.",
      "The independent 900-token output budget and protected paths cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "list_dir",
      description: "List visible workspace entries. Build and dependency folders are omitted.",
      inputSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async ({ path = ".", folder }, execution) => {
      const workspaceFolders = resolvePluginWorkspaceFolders(context, workspaceRoot);
      const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
      let scopes;
      try {
        scopes = await resolveFolderDirectoryScopes(
          workspaceFolders,
          protectedRoot,
          path === "." ? undefined : path,
          folder,
          { ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}) },
        );
      } catch (error) {
        return {
          content: error instanceof Error ? error.message : String(error),
          isError: true,
        };
      }

      const scopedBuckets: string[][] = [];
      for (const scope of scopes) {
        let entries;
        try {
          entries = await readdir(scope.dirPath, { withFileTypes: true });
        } catch (error) {
          if (scopes.length > 1) {
            scopedBuckets.push([`err ${scope.folder.alias}: ${error instanceof Error ? error.message : String(error)}`]);
            continue;
          }
          return {
            content: error instanceof Error ? error.message : String(error),
            isError: true,
          };
        }

        const visible = entries
          .filter((entry) => !IGNORED_ENTRIES.has(entry.name))
          .sort((left, right) => left.name.localeCompare(
            right.name,
            undefined,
            { sensitivity: "base" },
          ));
        const prefix = workspaceFolders.length > 1 && scopes.length > 1
          ? `${scope.folder.alias}/`
          : "";
        scopedBuckets.push(visible.map((entry) => `${entry.isDirectory() ? "dir" : "file"} ${prefix}${entry.name}`));
      }

      const totalEntries = scopedBuckets.reduce((sum, bucket) => sum + bucket.length, 0);
      if (totalEntries === 0) return { content: "(empty)" };

      const entryLimit = entryLimitProgram.value();
      const selectedByScope: string[][] = scopedBuckets.map(() => []);
      const cursors = scopedBuckets.map(() => 0);
      let shown = 0;
      let usedTokens = 0;

      // Round-robin across scopes so multi-folder listings never hide later folders behind a large first folder.
      let madeProgress = true;
      while (madeProgress && shown < entryLimit) {
        madeProgress = false;
        for (let i = 0; i < scopedBuckets.length; i += 1) {
          if (shown >= entryLimit) break;
          const bucket = scopedBuckets[i]!;
          const cursor = cursors[i]!;
          if (cursor >= bucket.length) continue;
          const line = bucket[cursor]!;
          const lineTokens = estimateTextTokens(line) + 1;
          if (usedTokens + lineTokens > MAX_LIST_TOKENS) {
            cursors[i] = bucket.length;
            continue;
          }
          selectedByScope[i]!.push(line);
          cursors[i] = cursor + 1;
          usedTokens += lineTokens;
          shown += 1;
          madeProgress = true;
        }
      }

      const orderedLines = selectedByScope.flat();
      if (shown === totalEntries) return { content: orderedLines.join("\n") };

      const omitted = totalEntries - shown;
      return {
        content: `${orderedLines.join("\n")}\n... ${omitted} more entries omitted.`,
      };
    },
    program: entryLimitProgram.program,
    commitCandidate: entryLimitProgram.commitCandidate,
  });

  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
