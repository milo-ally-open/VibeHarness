import { promises as fs } from "node:fs";
import { extname, resolve } from "node:path";
import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  createNumericToolProgram,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { z } from "zod";
import { resolveWorkspacePath } from "../../workspace/Files/workspacePath.js";
import { loadLspConfig, supportedExtensions } from "../../lsp/Config/config.js";
import { formatToolDiagnostics } from "../../lsp/Format/format.js";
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
  inject: [ToolCatalogToken],
}, async (context) => {
  const workspace = resolve(context.config.workspaceRoot);
  const protectedRoot = resolve(context.config.protectedRoot);
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const manager = new LspManager();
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
    execute: async ({ path, maxResults }, execution) => {
      try {
        const resolved = await resolveWorkspacePath(workspace, protectedRoot, path);
        if (resolved.symbolicLink) {
          throw new Error("Diagnostics does not follow symbolic links.");
        }
        const info = await fs.stat(resolved.path);
        const config = await loadLspConfig(workspace);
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
          cwd: workspace,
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
            workspace,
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

  return () => {
    registration.dispose();
    manager.disposeAll();
  };
});
