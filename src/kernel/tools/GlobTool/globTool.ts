import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  createNumericToolProgram,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import {
  resolveSearchRoot,
  runRipgrep,
  SEARCH_MAX_RESULTS,
  searchIgnoreArgs,
} from "../../workspace/Search/search.js";

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({
  pattern: z.string().trim().min(1).max(512),
  path: z.string().trim().min(1).optional(),
  maxResults: z.number().int().min(1).max(SEARCH_MAX_RESULTS).default(100),
});

export const glob = definePlugin({
  name: "@vibeharness/agent.glob",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
}, async (context) => {
  const workspaceRoot = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const resultLimitProgram = createNumericToolProgram({
    toolId: "glob",
    operation: "set_result_limit",
    setting: "maxResults",
    initialValue: SEARCH_MAX_RESULTS,
    minimum: 1,
    maximum: SEARCH_MAX_RESULTS,
    constraints: [
      "The result limit must be between 1 and 500 paths.",
      "Lower limits reduce output volume; workspace and ignore rules cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "glob",
      description: "Find workspace files by glob pattern without reading their contents.",
      inputSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async ({ pattern, path = ".", maxResults }, execution) => {
      try {
        const searchRoot = await resolveSearchRoot(workspaceRoot, protectedRoot, path);
      const resultLimit = Math.min(maxResults, resultLimitProgram.value());
      const matches: string[] = [];
        const result = await runRipgrep(workspaceRoot, [
          "--files",
          "--no-messages",
          "--color=never",
          "--no-require-git",
          "--sort",
          "path",
          "--glob",
          pattern,
          ...searchIgnoreArgs(workspaceRoot, protectedRoot),
          "--",
          searchRoot,
        ], execution.signal, (line) => {
          matches.push(line.replace(/\\/g, "/").replace(/^\.\//, ""));
          return matches.length <= resultLimit;
        });

        if (result.timedOut) throw new Error("File search timed out.");
        if (result.code !== 0 && result.code !== 1 && !result.stoppedEarly) {
          throw new Error(result.stderr.trim() || "File search failed.");
        }

        const truncated = matches.length > resultLimit || result.stoppedEarly;
        const visible = matches.slice(0, resultLimit);
        const content = visible.length === 0
          ? "(no matching files)"
          : visible.join("\n");
        return {
          content: truncated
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
