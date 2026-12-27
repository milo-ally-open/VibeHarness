import { promises as fs } from "node:fs";
import { extname, resolve } from "node:path";
import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  ToolExecutionMiddlewareRegistryToken,
  createNumericToolProgram,
  type ToolCatalog,
  type ToolExecutionMiddlewareRegistry,
} from "@vibeharness/sdk";
import { z } from "zod";
import {
  resolveFolderPathTarget,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";
import { loadLspConfig, supportedExtensions } from "../../lsp/Config/config.js";
import { formatLspFeedback, formatToolDiagnostics } from "../../lsp/Format/format.js";
import { LspManager } from "../../lsp/Runtime/manager.js";

const MAX_SCAN_FILES = 20;
const MAX_SCAN_DEPTH = 6;

const ignoredNames = new Set([
  ".git", ".hg", ".svn", ".meowcode", "node_modules", "dist", "build",
  "out", ".venv", "venv", "__pycache__", "target", ".next", ".turbo", ".cache",
]);

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({
  path: z.string().trim().min(1).default("."),
  folder: z.string().trim().min(1).optional(),
  maxResults: z.number().int().min(1).max(100).default(50),
});

async function collectSourceFiles(
  root: string,
  extensions: Set<string>,
): Promise<string[]> {
  const files: string[] = [];

  const visit = async (directory: string, depth: number): Promise<void> => {
    if (files.length >= MAX_SCAN_FILES || depth > MAX_SCAN_DEPTH) return;

    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (files.length >= MAX_SCAN_FILES) return;
      if (entry.name.startsWith(".") || ignoredNames.has(entry.name)) continue;

      const target = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(target, depth + 1);
      } else if (entry.isFile() && extensions.has(extname(entry.name).slice(1).toLowerCase())) {
        files.push(target);
      }
    }
  };

  await visit(root, 0);
  return files;
}

export const diagnostics = definePlugin({
  name: "@vibeharness/agent.diagnostics",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, ToolExecutionMiddlewareRegistryToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const workspace = resolve(context.config.workspaceRoot);
  const protectedRoot = resolve(context.config.protectedRoot);
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const middlewareRegistry: ToolExecutionMiddlewareRegistry = context.get(
    ToolExecutionMiddlewareRegistryToken,
  );
  const manager = new LspManager();
  const feedbackCounts = new Map<string, number>();
  const resultLimitProgram = createNumericToolProgram({
    toolId: "diagnostics",
    operation: "set_result_limit",
    setting: "maxResults",
    initialValue: 50,
    minimum: 1,
    maximum: 100,
    constraints: [
      "The result limit must stay between 1 and 100 diagnostics.",
      "Programming this limit cannot change workspace scope or language-server configuration.",
    ],
  });

  const tool = defineTool({
    definition: {
      name: "diagnostics",
      description: "Get language-server type errors and warnings for a workspace file or directory. Read-only.",
      inputSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async ({ path, folder, maxResults }, execution) => {
      try {
        const workspaceFolders = resolvePluginWorkspaceFolders(context, workspace);
        const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
        const resolved = await resolveFolderPathTarget(workspaceFolders, protectedRoot, path, {
          ...(folder ? { folder } : {}),
          allowDirectory: true,
          ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
        });
        if (resolved.symbolicLink) {
          throw new Error("Diagnostics does not follow symbolic links.");
        }
        const targetWorkspace = resolved.canonicalFolderRoot;
        const info = await fs.stat(resolved.path);
        const config = await loadLspConfig(targetWorkspace);
        if (config.disabled) {
          return { content: "[diagnostics] LSP diagnostics are disabled by .meowcode/lsp.json." };
        }

        let files: string[];
        let scannedDirectory = false;
        if (info.isDirectory()) {
          scannedDirectory = true;
          files = await collectSourceFiles(resolved.path, supportedExtensions(config));
          if (!files.length) {
            return { content: "[diagnostics] No source files for a configured language server." };
          }
        } else if (info.isFile()) {
          files = [resolved.path];
        } else {
          return { content: `Not a file or directory: ${path}`, isError: true };
        }

        const result = await manager.diagnose({
          cwd: targetWorkspace,
          files,
          ...(execution.signal ? { signal: execution.signal } : {}),
          timeoutMs: 6_000,
        });
        const capped = scannedDirectory && files.length >= MAX_SCAN_FILES
          ? "\n[diagnostics] Directory scan capped at 20 files; pass a specific file for full coverage."
          : "";

        return {
          content: formatToolDiagnostics(
            result,
            targetWorkspace,
            Math.min(maxResults, resultLimitProgram.value()),
          ) + capped,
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
  const feedbackMiddleware = middlewareRegistry.register(async (call, next) => {
    const result = await next();
    if (
      result.isError
      || !["write", "edit", "multi_edit"].includes(call.tool)
      || call.context.signal?.aborted
    ) return result;

    const feedbackCount = feedbackCounts.get(call.context.runId) ?? 0;
    if (feedbackCount >= 2) return result;

    const args = typeof call.arguments === "object" && call.arguments !== null
      ? call.arguments as Record<string, unknown>
      : {};
    const workspaceFolders = resolvePluginWorkspaceFolders(context, workspace);
    const topFolder = typeof args.folder === "string" && args.folder.trim() ? args.folder : undefined;
    const requestedEntries = call.tool === "multi_edit" && Array.isArray(args.edits)
      ? args.edits.flatMap((edit) => {
          if (typeof edit !== "object" || edit === null) return [];
          const record = edit as Record<string, unknown>;
          const target = record.path ?? args.path;
          const editFolder = typeof record.folder === "string" && record.folder.trim()
            ? record.folder
            : topFolder;
          return typeof target === "string" && target.trim()
            ? [{ target, ...(editFolder ? { folder: editFolder } : {}) }]
            : [];
        })
      : typeof args.path === "string" && args.path.trim()
        ? [{ target: args.path, ...(topFolder ? { folder: topFolder } : {}) }]
        : [];
    if (!requestedEntries.length) return result;

    try {
      const filesByWorkspace = new Map<string, Set<string>>();
      const allowOutsideWorkspace = await sessionHasFullAccess(context, call.context.sessionId);
      for (const entry of requestedEntries) {
        const resolved = await resolveFolderPathTarget(workspaceFolders, protectedRoot, entry.target, {
          ...(entry.folder ? { folder: entry.folder } : {}),
          ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
        });
        if (resolved.symbolicLink) continue;
        let bucket = filesByWorkspace.get(resolved.canonicalFolderRoot);
        if (!bucket) {
          bucket = new Set<string>();
          filesByWorkspace.set(resolved.canonicalFolderRoot, bucket);
        }
        bucket.add(resolved.path);
      }

      const feedbacks: string[] = [];
      for (const [folderRoot, fileSet] of filesByWorkspace) {
        const diagnosticsResult = await manager.diagnose({
          cwd: folderRoot,
          files: [...fileSet],
          ...(call.context.signal ? { signal: call.context.signal } : {}),
          timeoutMs: 6_000,
        });
        if (call.context.signal?.aborted || !diagnosticsResult.diagnostics.length) continue;
        const feedback = formatLspFeedback(diagnosticsResult, folderRoot);
        if (feedback) feedbacks.push(feedback);
      }
      if (!feedbacks.length) return result;
      const feedback = feedbacks.join("\n\n");

      feedbackCounts.set(call.context.runId, feedbackCount + 1);
      if (feedbackCounts.size > 128) {
        const oldestRun = feedbackCounts.keys().next().value;
        if (oldestRun !== undefined) feedbackCounts.delete(oldestRun);
      }

      return {
        ...result,
        content: [
          result.content,
          feedback,
          "[Automatic verification feedback. Fix these errors in this turn before finishing.]",
        ].filter(Boolean).join("\n\n"),
      };
    } catch (error) {
      console.warn(
        `[vibeharness] post-write LSP diagnostics skipped: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return result;
    }
  }, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });

  return () => {
    registration.dispose();
    feedbackMiddleware.dispose();
    manager.disposeAll();
  };
});
