import {
  SubagentRunnerToken,
  ToolCatalogToken,
  definePlugin,
  defineTool,
} from "@vibeharness/sdk";
import type { Tool, ToolCatalog } from "@vibeharness/sdk";
import { z } from "zod";
import { findAgentRole, readAgentArchitecture } from "../../architecture/AgentArchitecture.js";

const inputSchema = z.object({
  task: z.string().trim().min(1).max(8_000),
  role: z.string().trim().min(1).max(40).optional(),
});

export const taskTool = definePlugin({
  name: "@vibeharness/agent.task-tool",
  version: "0.1.0",
  inject: [ToolCatalogToken, SubagentRunnerToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const runner = context.get(SubagentRunnerToken);
  const task = defineTool({
    definition: {
      name: "task",
      description: [
        "Delegate a bounded task to a child Agent and return its concise report.",
        "Optionally set role to an Agent architecture role id; omit it to use the general role.",
      ].join(" "),
      inputSchema,
      timeoutMs: 6 * 60_000,
      permissions: ["agent:delegate"],
      maxOutputBytes: 16_000,
    },
    execute: async ({ task: assignedTask, role: requestedRole }, execution) => {
      try {
        const architecture = await readAgentArchitecture();
        const role = findAgentRole(architecture, requestedRole);
        const result = await runner.run({
          parentRunId: execution.runId,
          sessionId: execution.sessionId,
          task: `[vibeharness-role:${role.id}]\n${assignedTask}`,
          depth: 0,
          budget: {
            maxTokens: role.maxTokens,
            maxToolCalls: role.maxToolCalls,
            deadlineMs: 5 * 60_000,
          },
        }, { ...(execution.signal === undefined ? {} : { signal: execution.signal }) });
        const report = result.summary.trim() || "The child Agent returned no text summary.";
        return {
          content: [
            report.slice(0, 12_000),
            `Child session: ${result.sessionId ?? "unavailable"}`,
            `Tool calls: ${result.toolCalls ?? 0}`,
            result.usage === undefined ? undefined : `Token usage: ${result.usage.inputTokens} input, ${result.usage.outputTokens} output`,
          ].filter(Boolean).join("\n\n"),
        };
      } catch (error) {
        return {
          content: error instanceof Error ? error.message : String(error),
          isError: true,
        };
      }
    },
  });
  const registeredTool: Tool<unknown> = {
    id: task.id,
    definition: task.definition,
    program: task.program,
    execute: async (args, execution) => {
      const release = context.acquireOperation();
      try {
        return await task.execute(args, execution);
      } finally {
        release();
      }
    },
  };
  const registration = catalog.register(registeredTool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
