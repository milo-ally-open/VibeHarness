import { createNumericToolProgram, definePlugin, defineTool, ToolCatalogToken } from "@vibeharness/sdk";
import { z } from "zod";
import { BackgroundJobsToken } from "../../runtimes/backgroundJobs.js";

const waitProgram = createNumericToolProgram({
  toolId: "background_jobs", operation: "set_max_wait_ms", setting: "maxWaitMs",
  initialValue: 30_000, minimum: 1, maximum: 30_000,
  constraints: ["Waiting cannot exceed 30 seconds per call."],
});

export const backgroundTool = definePlugin({
  name: "@vibeharness/agent.background-tool",
  version: "0.1.0",
  inject: [ToolCatalogToken, BackgroundJobsToken],
}, (context) => {
  const jobs = context.get(BackgroundJobsToken);
  const catalog = context.get(ToolCatalogToken);
  const tool = defineTool({
    definition: {
      name: "background_jobs",
      description: "List this session's background commands, inspect output, wait (up to 30 seconds), or cancel a job started by exec.",
      inputSchema: z.object({
        action: z.enum(["list", "status", "wait", "cancel"]),
        id: z.string().optional(),
        timeout_ms: z.number().int().min(1).max(30_000).optional(),
      }),
      timeoutMs: 35_000,
      permissions: ["workspace:exec"],
    },
    execute: async ({ action, id, timeout_ms }, execution) => {
      if (action === "list") return { content: JSON.stringify(jobs.list(execution.sessionId)) };
      if (!id) throw new Error("A background job id is required.");
      const result = await jobs.operate(execution.sessionId, id, action, Math.min(timeout_ms ?? 1000, waitProgram.value()));
      return {
        content: JSON.stringify(result),
        ...(result.result?.fileChanges ? { fileChanges: result.result.fileChanges } : {}),
      };
    },
    program: waitProgram.program,
    commitCandidate: waitProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
