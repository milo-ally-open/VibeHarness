import {
  SubagentRunnerToken,
  definePlugin,
  type AgentRuntime,
  type SubagentRequest,
  type SubagentResult,
} from "@vibeharness/sdk";
import { randomUUID } from "node:crypto";
import { findAgentRole, readAgentArchitecture } from "./AgentArchitecture.js";

const MAX_TRACKED_PARENTS = 2_000;
const TRACKING_TTL_MS = 30 * 60_000;

export interface SubagentHostOptions {
  readonly linkSession?: (childSessionId: string, parentSessionId: string) => () => void;
}

interface ParentActivity {
  count: number;
  touchedAt: number;
}

export function subagentRunnerPlugin(runtime: AgentRuntime, options: SubagentHostOptions = {}) {
  const depthByRun = new Map<string, number>();
  const activityByParent = new Map<string, ParentActivity>();

  const runner = {
    async run(
      request: SubagentRequest,
      runOptions?: { readonly signal?: AbortSignal },
    ): Promise<SubagentResult> {
      pruneActivity(activityByParent);
      const architecture = await readAgentArchitecture();
      const parentDepth = depthByRun.get(request.parentRunId) ?? 0;
      const depth = parentDepth + 1;
      if (depth > architecture.maxDepth) {
        throw new Error(`Subagent depth limit reached (maximum depth: ${architecture.maxDepth}).`);
      }

      const activity = activityByParent.get(request.parentRunId) ?? { count: 0, touchedAt: Date.now() };
      if (activity.count >= architecture.maxChildrenPerRun) {
        throw new Error(`A run may start at most ${architecture.maxChildrenPerRun} child agents.`);
      }
      const roleMatch = /^\[vibeharness-role:([a-z0-9-]+)\]\n/.exec(request.task);
      const role = findAgentRole(architecture, roleMatch?.[1]);
      const task = roleMatch ? request.task.slice(roleMatch[0].length) : request.task;
      activity.count += 1;
      activity.touchedAt = Date.now();
      activityByParent.set(request.parentRunId, activity);

      const sessionId = `subagent-${randomUUID()}`;
      const runId = randomUUID();
      const unlink = options.linkSession?.(sessionId, request.sessionId);
      depthByRun.set(runId, depth);
      const summary: string[] = [];
      let toolCalls = 0;
      let budgetNote = "";

      try {
        for await (const event of runtime.run({
          sessionId,
          runId,
          message: task,
          instructions: [
            "You are a delegated child Agent.",
            `Your assigned role is '${role.name}'. ${role.instructions}`,
            "Complete only the assigned task and return a concise, evidence-based report to the parent Agent.",
            "The host enforces tool permissions and a strict per-child budget.",
          ].join(" "),
          ...(request.budget === undefined ? {} : { budget: request.budget }),
          ...(runOptions?.signal === undefined ? {} : { signal: runOptions.signal }),
        })) {
          if (event.type === "text_delta") summary.push(event.text);
          if (event.type === "tool_start") toolCalls += 1;
          if (event.type === "budget_exhausted") {
            budgetNote = `The child Agent stopped because its ${event.reason} budget was exhausted.`;
          }
          if (event.type === "error") throw event.error;
        }
      } finally {
        depthByRun.delete(runId);
        unlink?.();
      }

      const text = summary.join("").trim();
      return {
        summary: [text, budgetNote].filter(Boolean).join("\n\n"),
        sessionId,
        toolCalls,
        usage: runtime.usage(runId),
      };
    },
  };

  return definePlugin({
    name: "@vibeharness/agent.subagent-runner",
    version: "0.1.0",
    provides: [SubagentRunnerToken],
  }, (context) => {
    context.provide(SubagentRunnerToken, runner);
  });
}

function pruneActivity(activityByParent: Map<string, ParentActivity>): void {
  const now = Date.now();
  for (const [runId, activity] of activityByParent) {
    if (now - activity.touchedAt > TRACKING_TTL_MS) activityByParent.delete(runId);
  }
  while (activityByParent.size > MAX_TRACKED_PARENTS) {
    const oldest = activityByParent.keys().next().value;
    if (oldest === undefined) break;
    activityByParent.delete(oldest);
  }
}
