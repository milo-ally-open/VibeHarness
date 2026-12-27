import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  createNumericToolProgram,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import {
  runRipgrep,
  SEARCH_MAX_RESULTS,
  searchIgnoreArgs,
} from "../../workspace/Search/search.js";
import {
  resolveFolderDirectoryScopes,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_CONTEXT_LINES = 10;
const MAX_MATCH_LINE_CHARS = 500;

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({
  pattern: z.string().min(1).max(512),
  path: z.string().trim().min(1).optional(),
  paths: z.array(z.string().trim().min(1)).min(1).max(20).optional(),
  folder: z.string().trim().min(1).optional(),
  fixed: z.boolean().default(false),
  caseSensitive: z.boolean().default(true),
  contextLines: z.number().int().min(0).max(MAX_CONTEXT_LINES).default(0),
  maxResults: z.number().int().min(1).max(SEARCH_MAX_RESULTS).default(100),
});

interface RipgrepEvent {
  readonly type?: string;
  readonly data?: {
    readonly path?: { readonly text?: string };
    readonly line_number?: number;
    readonly lines?: { readonly text?: string };
  };
}

function formatLine(
  event: RipgrepEvent,
  root: string,
  folderAlias?: string,
  outsideWorkspace?: boolean,
): string | undefined {
  const data = event.data;
  const path = data?.path?.text;
  if (!path || data?.line_number === undefined) return undefined;
  const text = data.lines?.text?.replace(/\r?\n$/, "") ?? "";
  const bounded = text.length <= MAX_MATCH_LINE_CHARS
    ? text
    : `${text.slice(0, MAX_MATCH_LINE_CHARS)}…[+${text.length - MAX_MATCH_LINE_CHARS} chars]`;
  if (outsideWorkspace) {
    const absPath = isAbsolute(path) ? path : resolve(root, path);
    return `${absPath}:${data.line_number}: ${bounded}`;
  }
  const displayPath = (isAbsolute(path) ? relative(root, path) : path)
    .replace(/^\.([\\/])/, "")
    .replace(/\\/g, "/");
  const prefixed = folderAlias ? `${folderAlias}/${displayPath}` : displayPath;
  return `${prefixed}:${data.line_number}: ${bounded}`;
}

export const grep = definePlugin({
  name: "@vibeharness/agent.grep",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const workspaceRoot = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const resultLimitProgram = createNumericToolProgram({
    toolId: "grep",
    operation: "set_result_limit",
    setting: "maxResults",
    initialValue: SEARCH_MAX_RESULTS,
    minimum: 1,
    maximum: SEARCH_MAX_RESULTS,
    constraints: [
      "The result limit must be between 1 and 500 matches.",
      "Lower limits reduce output volume; workspace and ignore rules cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "grep",
      description: "Search workspace text with a literal or regular expression; "
        + "path accepts a file or directory; show matching paths and line numbers. "
        + "Use paths to search up to 20 files/directories together, or combine related patterns with regex alternatives.",
      inputSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async ({
      pattern,
      path = ".",
      paths,
      folder,
      fixed,
      caseSensitive,
      contextLines,
      maxResults,
    }, execution) => {
      try {
        const resultLimit = Math.min(maxResults, resultLimitProgram.value());
        const workspaceFolders = resolvePluginWorkspaceFolders(context, workspaceRoot);
        const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
        const resolvedScopes = (await Promise.all((paths ?? [path]).map((target) => resolveFolderDirectoryScopes(
          workspaceFolders,
          protectedRoot,
          target === "." ? undefined : target,
          folder,
          { allowFile: true, ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}) },
        )))).flat();
        const scopes = [...new Map(resolvedScopes.map((scope) => [scope.dirPath, scope])).values()];
        const matches: string[] = [];
        const seen = new Set<string>();
        let matchCount = 0;
        let stoppedEarly = false;
        const useAlias = workspaceFolders.length > 1;
        for (const scope of scopes) {
          if (matchCount >= resultLimit) break;
          const folderRoot = await realpath(scope.folder.path);
          const args = [
            "--json",
            "--no-messages",
            "--color=never",
            "--no-require-git",
            "--sort",
            "path",
            ...searchIgnoreArgs(folderRoot, protectedRoot),
            ...(caseSensitive ? [] : ["--ignore-case"]),
            ...(fixed ? ["--fixed-strings"] : []),
            ...(contextLines === 0 ? [] : ["--context", String(contextLines)]),
            "--",
            pattern,
            scope.dirPath,
          ];
          const result = await runRipgrep(folderRoot, args, execution.signal, (line) => {
            let event: RipgrepEvent;
            try {
              event = JSON.parse(line) as RipgrepEvent;
            } catch {
              return;
            }

            if (event.type === "match") {
              if (matchCount >= resultLimit) return false;
              matchCount += 1;
            }
            if (event.type !== "match" && event.type !== "context") return;
            const formatted = formatLine(
              event,
              folderRoot,
              useAlias && !scope.outsideWorkspace ? scope.folder.alias : undefined,
              scope.outsideWorkspace,
            );
            if (formatted && !seen.has(formatted)) {
              seen.add(formatted);
              matches.push(formatted);
            }
          });

          if (result.timedOut) throw new Error("Content search timed out.");
          if (result.code !== 0 && result.code !== 1 && !result.stoppedEarly) {
            throw new Error(result.stderr.trim() || "Content search failed.");
          }
          if (result.stoppedEarly) stoppedEarly = true;
        }

        const content = matches.length === 0 ? "(no matches)" : matches.join("\n");
        return {
          content: matchCount >= resultLimit || stoppedEarly
            ? `${content}\n... results limited to ${resultLimit}; narrow the pattern or ask to raise the tool limit.`
            : content,
        };
      } catch (error) {
        return {
          content: error instanceof Error ? error.message : String(error),
          isError: true,
        };
      }
    },
    program: resultLimitProgram.program,
    commitCandidate: resultLimitProgram.commitCandidate,
  });

  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
