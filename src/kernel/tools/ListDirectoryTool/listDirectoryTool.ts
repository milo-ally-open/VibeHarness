import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  createNumericToolProgram,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { readdir, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { estimateTextTokens } from "../../context/Window/tokenBudget.js";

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
});

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export const listDirectory = definePlugin({
  name: "@vibeharness/agent.list-directory",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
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
    execute: async ({ path = "." }) => {
      if (isAbsolute(path)) {
        return { content: "Path must be relative to the task workspace.", isError: true };
      }
      const candidate = resolve(workspaceRoot, path);
      if (!within(workspaceRoot, candidate)) {
        return { content: "Path must stay inside the task workspace.", isError: true };
      }

      let directory: string;
      try {
        directory = await realpath(candidate);
      } catch (error) {
        return {
          content: error instanceof Error ? error.message : String(error),
          isError: true,
        };
      }
      if (!within(workspaceRoot, directory)) {
        return { content: "Resolved path escapes the task workspace.", isError: true };
      }
      if (within(protectedRoot, directory)) {
        return { content: "Agent implementation files are protected.", isError: true };
      }

      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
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
      const lines = visible.map((entry) =>
        `${entry.isDirectory() ? "dir" : "file"} ${entry.name}`);
      if (lines.length === 0) lines.push("(empty)");

      let shown = 0;
      let usedTokens = 0;
      const entryLimit = entryLimitProgram.value();
      for (const line of lines) {
        const lineTokens = estimateTextTokens(line) + 1;
        if (shown >= entryLimit || usedTokens + lineTokens > MAX_LIST_TOKENS) break;
        usedTokens += lineTokens;
        shown += 1;
      }
      if (shown === lines.length) return { content: lines.join("\n") };

      const omitted = lines.length - shown;
      return {
        content: `${lines.slice(0, shown).join("\n")}\n... ${omitted} more entries omitted.`,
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
