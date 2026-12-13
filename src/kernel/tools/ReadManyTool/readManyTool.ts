import {
  createNumericToolProgram,
  definePlugin,
  ToolCatalogToken,
  defineTool,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { extname, relative, resolve } from "node:path";
import { realpath } from "node:fs/promises";
import { z } from "zod";
import { readWorkspaceFile } from "../ReadTool/readTool.js";

const MAX_READ_MANY_PATHS = 12;
const DEFAULT_READ_LINES = 400;
const MAX_READ_LINES = 800;
const TOTAL_READ_BUDGET_TOKENS = 3_500;

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({
  paths: z.array(z.string().trim().min(1)).min(1).max(MAX_READ_MANY_PATHS),
  limit: z.number().int().min(1).max(MAX_READ_LINES).optional(),
});

function dedupeKey(root: string, path: string): string {
  const normalized = relative(root, resolve(root, path)).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function displayPath(path: string): string {
  return path.replace(/[\r\n]/g, " ");
}

function readError(path: string, error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error
    && error.code === "ENOENT") {
    return `File not found: ${path}.`;
  }
  return error instanceof Error ? error.message : String(error);
}

export const readMany = definePlugin({
  name: "@vibeharness/agent.read-many",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const lineLimitProgram = createNumericToolProgram({
    toolId: "read_many",
    operation: "set_line_limit",
    setting: "maxLinesPerFile",
    initialValue: 400,
    minimum: 1,
    maximum: MAX_READ_LINES,
    constraints: [
      "The per-file line limit must be between 1 and 800.",
      "The shared 3500-token budget and workspace protections cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "read_many",
      description: "Read several workspace files in one call. The token budget is shared fairly. "
        + "Each section uses read's line-number format; use read for images or focused continuation.",
      inputSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async ({ paths, limit }) => {
      const unique: string[] = [];
      const seen = new Set<string>();
      for (const path of paths) {
        const key = dedupeKey(root, path);
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(path);
      }

      const budgetPerFile = Math.max(
        128,
        Math.floor(TOTAL_READ_BUDGET_TOKENS / unique.length),
      );
      const sections = await Promise.all(unique.map(async (path) => {
        let content: string;
        try {
          const result = await readWorkspaceFile(root, protectedRoot, path, {
            limit: extname(path).toLowerCase() === ".pdf"
              ? limit ?? DEFAULT_READ_LINES
              : Math.min(limit ?? lineLimitProgram.value(), lineLimitProgram.value()),
            budgetTokens: budgetPerFile,
          });
          content = result.content;
        } catch (error) {
          content = readError(path, error);
        }
        return `=== ${displayPath(path)} ===\n${content}`;
      }));

      return {
        content: `Read ${unique.length} files:\n\n${sections.join("\n\n")}`,
      };
    },
    program: lineLimitProgram.program,
    commitCandidate: lineLimitProgram.commitCandidate,
  });

  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
