import { createNumericToolProgram, definePlugin, defineTool } from "@vibeharness/sdk";
import { ToolCatalogToken, type ToolCatalog } from "@vibeharness/tool";
import { z } from "zod";
import { BackgroundJobsToken, type BackgroundJobs } from "../../runtimes/backgroundJobs.js";
import { bundledToolExecutable } from "../../runtimes/toolRuntime.js";
import { ReplSessions } from "./replSessions.js";

function replTool(language: "python" | "node", sessions: ReplSessions) {
  const program = createNumericToolProgram({
    toolId: language === "python" ? "python_repl" : "nodejs_repl",
    operation: "set_max_cell_characters", setting: "maxCellCharacters",
    initialValue: 100_000, minimum: 1, maximum: 100_000,
    constraints: ["A cell may contain at most 100000 characters."],
  });
  return defineTool({
    definition: {
      name: language === "python" ? "python_repl" : "nodejs_repl",
      description: `Run a ${language} code cell in a persistent, session-scoped bundled runtime. Variables and imports persist across cells with the same folder and name. Returns stdout, stderr and the final expression. Set reset=true to start a fresh namespace. Cells time out after 60 seconds. Use exec for package installation or long-running commands.`,
      inputSchema: z.object({
        code: z.string().min(1).max(100_000),
        folder: z.string().optional(),
        name: z.string().min(1).max(64).optional(),
        reset: z.boolean().optional(),
      }),
      permissions: ["workspace:exec"],
      timeoutMs: 90_000,
    },
    execute: async ({ code, folder, name, reset }, context) => {
      if (code.length > program.value()) return { content: `Cell exceeds the ${program.value()}-character limit.`, isError: true };
      if (!bundledToolExecutable(language)) {
        return { content: `Bundled ${language} runtime is unavailable. Prepare the application tool runtimes first.`, isError: true };
      }
      const result = await sessions.execute(language, code, folder, name ?? "default", reset === true, context);
      return { content: JSON.stringify(result), ...(result.failed ? { isError: true } : {}) };
    },
    program: program.program,
    commitCandidate: program.commitCandidate,
  });
}

export const replTools = definePlugin({
  name: "@vibeharness/agent.repl-tools",
  version: "0.1.0",
  inject: [ToolCatalogToken, BackgroundJobsToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const jobs: BackgroundJobs = context.get(BackgroundJobsToken);
  const sessions = new ReplSessions(catalog, jobs);
  const owner = { pluginName: context.plugin.name, instanceId: context.plugin.instanceId, isActive: () => context.isActive };
  const registrations = (["python", "node"] as const).map((language) => catalog.register(replTool(language, sessions), owner));
  return async () => {
    await sessions.dispose();
    for (const registration of registrations.reverse()) registration.dispose();
  };
});
