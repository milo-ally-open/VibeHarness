import {
  createNumericToolProgram,
  SubagentRunnerToken,
  ToolCatalogToken,
  definePlugin,
  defineTool,
} from "@vibeharness/sdk";
import type { Tool, ToolCatalog } from "@vibeharness/sdk";
import { z } from "zod";
import {
  findAgentRole,
  findCustomRoleBase,
  readAgentArchitecture,
  WorkflowSessionToken,
} from "../../architecture/module.js";
import type { ChildResult } from "../../subagents/Results/childResult.js";
import { resolveWorkflowLimit } from "../../architecture/Workflow/workflowRuntime.js";

const inputSchema = z.object({
  mode: z.enum(["spawn", "wait"]).optional(),
  task: z.string().trim().min(1).optional(),
  background: z.boolean().optional(),
  agent_id: z.string().trim().min(1).max(500).optional(),
  timeout_ms: z.number().safe().int().min(0).optional(),
  role: z.string().trim().min(1).max(40).optional(),
  laneId: z.string().trim().min(1).max(41).optional(),
}).superRefine((input, refinement) => {
  const isWaitMode = input.mode === "wait" || (input.mode === undefined && Boolean(input.agent_id) && !input.task);
  if (isWaitMode) {
    if (!input.agent_id) {
      refinement.addIssue({
        code: "custom",
        path: ["agent_id"],
        message: "agent_id is required in wait mode.",
      });
    }
  } else if (!input.task) {
    refinement.addIssue({
      code: "custom",
      path: ["task"],
      message: "task is required when starting a child Agent.",
    });
  }
});

export const taskTool = definePlugin({
  name: "@vibeharness/agent.task-tool",
  version: "0.1.0",
  inject: [ToolCatalogToken, SubagentRunnerToken],
  optionalInject: [WorkflowSessionToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const runner = context.get(SubagentRunnerToken);
  const taskSizeProgram = createNumericToolProgram({
    toolId: "task",
    operation: "set_max_task_characters",
    setting: "maxTaskCharacters",
    initialValue: 8_000,
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    constraints: [
      "This setting controls the maximum character count for a child assignment.",
      "Role selection, workflow gates, child budgets, nesting limits, and host result validation cannot be changed.",
    ],
  });
  const task = defineTool({
    definition: {
      name: "task",
      description: [
        "Delegate a bounded task to a child Agent and return its concise report.",
        "Delegation does not enable Goal mode or create a durable goal. Track ordinary task progress with update_plan when useful.",
        "Set background=true to start independent work and return an agent_id immediately; to wait for its result, pass mode='wait' and agent_id (with optional timeout_ms).",
        "Optionally set role to a registered Agent role or a role type from the active workflow; omit it to use the general role.",
        "For an active governed workflow, dispatch the role named by the current gate; include laneId for T2 lanes.",
      ].join(" "),
      inputSchema,
      permissions: ["agent:delegate"],
      maxOutputBytes: 16_000,
    },
    execute: async ({
      mode,
      task: assignedTask,
      background,
      agent_id: agentId,
      timeout_ms: timeoutMs,
      role: requestedRole,
      laneId,
    }, execution) => {
      try {
        const isWaitMode = mode === "wait" || (mode === undefined && Boolean(agentId) && !assignedTask);
        if (isWaitMode) {
          if (!runner.waitFor) {
            throw new Error("This Agent runtime does not support background task waiting.");
          }
          const result = await runner.waitFor(agentId!, {
            parentSessionId: execution.sessionId,
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
            ...(execution.signal === undefined ? {} : { signal: execution.signal }),
          });
          return {
            content: result.summary,
            ...(result.status === "failed" || result.status === "aborted"
              ? { isError: true }
              : {}),
          };
        }
        if (!assignedTask) throw new Error("A child task description is required.");
        if (assignedTask.length > taskSizeProgram.value()) {
          throw new Error(
            `Child task exceeds the configured ${taskSizeProgram.value()}-character limit.`,
          );
        }
        const architecture = await readAgentArchitecture();
        const roleId = requestedRole ?? "general";
        const role = roleId === "custom"
          ? findCustomRoleBase(architecture)
          : findAgentRole(architecture, roleId);
        const workflowRole = context.has(WorkflowSessionToken)
          ? await context.get(WorkflowSessionToken)
            .get(execution.sessionId)
            .then((workflow) => workflow.roleOverride(roleId))
          : undefined;
        const result = await runner.run({
          parentRunId: execution.runId,
          ...(execution.toolCallId === undefined
            ? {}
            : { parentCallId: execution.toolCallId }),
          sessionId: execution.sessionId,
          ...(execution.model === undefined ? {} : { model: execution.model }),
          ...(execution.reasoningEffort === undefined ? {} : { reasoningEffort: execution.reasoningEffort }),
          ...(workflowRole?.maxIterations === undefined
            ? {}
            : { maxIterations: workflowRole.maxIterations }),
          background: background === true,
          task: [
            `[vibeharness-role:${roleId}]`,
            ...(laneId ? [`[vibeharness-lane:${laneId}]`] : []),
            assignedTask,
          ].join("\n"),
          depth: 0,
          budget: {
            maxTokens: resolveWorkflowLimit(workflowRole?.maxTokens, role.maxTokens) ?? null,
            maxToolCalls: resolveWorkflowLimit(workflowRole?.maxToolCalls, role.maxToolCalls) ?? null,
            deadlineMs: resolveWorkflowLimit(
              workflowRole?.deadlineMs,
              role.deadlineMs,
            ) ?? null,
          },
        }, { ...(execution.signal === undefined ? {} : { signal: execution.signal }) });
        const report = result.summary.trim() || "The child Agent returned no text summary.";
        const childStatus = result.status;
        const childResult = (result as typeof result & { readonly childResult?: ChildResult })
          .childResult;
        let gateMessage: string | undefined;
        if (childResult && context.has(WorkflowSessionToken)) {
          const workflow = await context.get(WorkflowSessionToken).get(execution.sessionId);
          if (workflow.active) {
            const outcome = workflow.applyGate({
              ...(laneId === undefined ? {} : { laneId }),
              role: roleId,
              agentId: result.sessionId ?? execution.runId,
              evidence: {
                valid: childResult.valid,
                status: childResult.status === "blocked" ? "cancelled" : childResult.status,
                summary: childResult.summary,
                filesChanged: childResult.filesChanged,
                commands: childResult.commands,
                findings: childResult.findings,
                ...(childResult.invalidReason === undefined
                  ? {}
                  : { invalidReason: childResult.invalidReason }),
              },
            });
            gateMessage = outcome.message;
          }
        }
        return {
          content: [
            report.slice(0, 12_000),
            `Child session: ${result.sessionId ?? "unavailable"}`,
            `Tool calls: ${result.toolCalls ?? 0}`,
            result.usage === undefined ? undefined : `Token usage: ${result.usage.inputTokens} input, ${result.usage.outputTokens} output`,
            gateMessage,
          ].filter(Boolean).join("\n\n"),
          ...((childStatus && childStatus !== "completed" && childStatus !== "running")
            || (childResult && childResult.status !== "completed")
            ? { isError: true }
            : {}),
        };
      } catch (error) {
        return {
          content: error instanceof Error ? error.message : String(error),
          isError: true,
        };
      }
    },
    program: taskSizeProgram.program,
    commitCandidate: taskSizeProgram.commitCandidate,
  });
  const registeredTool: Tool<unknown> = {
    id: task.id,
    definition: task.definition,
    program: task.program,
    ...(task.commitCandidate === undefined
      ? {}
      : { commitCandidate: task.commitCandidate }),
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
