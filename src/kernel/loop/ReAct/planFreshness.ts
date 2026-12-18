import type { ConversationMessage, ModelToolCall } from "@vibeharness/sdk";
import type { ToolResult } from "@vibeharness/tool";

export const PLAN_NUDGE_STEP = 2;

const MUTATION_TOOLS = new Set([
  "write", "write_file", "edit", "edit_file", "multi_edit", "apply_patch",
  "delete_file", "move_file",
]);

export interface PlanFreshnessState {
  mutationsSincePlanCheck: number;
  nudgedAt: number;
  hasPlan: boolean;
  hasOpenSteps: boolean;
  noPlanNudged: boolean;
}

export type PlanNudge =
  | { readonly kind: "create" }
  | { readonly kind: "update" };

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function planStateFromArguments(value: unknown): Pick<PlanFreshnessState, "hasPlan" | "hasOpenSteps"> | undefined {
  const args = asRecord(value);
  if (!Array.isArray(args?.steps)) return undefined;
  const steps = args.steps.filter((step) => asRecord(step));
  if (steps.length === 0) return undefined;
  return {
    hasPlan: true,
    hasOpenSteps: steps.some((step) => {
      const status = asRecord(step)?.status;
      return status !== "completed" && status !== "cancelled";
    }),
  };
}

function historicalMutationWeight(message: ConversationMessage): number {
  if (message.role !== "tool" || message.isError || !MUTATION_TOOLS.has(message.name ?? "")) return 0;
  if (message.name === "multi_edit") {
    const count = /multi_edit:\s*(\d+)\s+files? updated/i.exec(message.content)?.[1];
    if (count) return Math.max(1, Number(count));
  }
  return 1;
}

/** Rebuild checklist freshness from the durable tool-call/result transcript. */
export function planFreshnessFromMessages(
  messages: readonly ConversationMessage[],
  noPlanNudged = false,
): PlanFreshnessState {
  const state: PlanFreshnessState = {
    mutationsSincePlanCheck: 0,
    nudgedAt: 0,
    hasPlan: false,
    hasOpenSteps: false,
    noPlanNudged,
  };
  const calls = new Map<string, ModelToolCall>();
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) calls.set(call.id, call);
      continue;
    }
    if (message.role !== "tool") continue;
    const call = message.toolCallId ? calls.get(message.toolCallId) : undefined;
    if (message.toolCallId) calls.delete(message.toolCallId);
    if (call?.name === "update_plan" && !message.isError) {
      const next = planStateFromArguments(call.arguments);
      if (next) {
        state.hasPlan = next.hasPlan;
        state.hasOpenSteps = next.hasOpenSteps;
        state.mutationsSincePlanCheck = 0;
        state.nudgedAt = 0;
        state.noPlanNudged = false;
      }
    } else {
      state.mutationsSincePlanCheck += historicalMutationWeight(message);
    }
  }
  return state;
}

function mutationWeight(tool: string, result: ToolResult): number {
  if (result.isError) return 0;
  const uniquePaths = new Set((result.fileChanges ?? []).map((change) => change.path));
  if (uniquePaths.size > 0) return uniquePaths.size;
  if (!MUTATION_TOOLS.has(tool)) return 0;
  if (tool === "multi_edit") {
    const count = /multi_edit:\s*(\d+)\s+files? updated/i.exec(result.content)?.[1];
    if (count) return Math.max(1, Number(count));
  }
  return 1;
}

export function recordPlanFreshnessToolResult(
  state: PlanFreshnessState,
  call: ModelToolCall,
  result: ToolResult,
): number {
  if (call.name === "update_plan") {
    const next = result.isError ? undefined : planStateFromArguments(call.arguments);
    if (next) {
      state.hasPlan = next.hasPlan;
      state.hasOpenSteps = next.hasOpenSteps;
      state.mutationsSincePlanCheck = 0;
      state.nudgedAt = 0;
      state.noPlanNudged = false;
    }
    return 0;
  }
  const weight = mutationWeight(call.name, result);
  state.mutationsSincePlanCheck += weight;
  return weight;
}

export function planNudge(state: PlanFreshnessState, isPlanMode = false): PlanNudge | undefined {
  if (!state.hasPlan) {
    if (isPlanMode || state.noPlanNudged || state.mutationsSincePlanCheck < 1) return undefined;
    state.noPlanNudged = true;
    return { kind: "create" };
  }
  if (!state.hasOpenSteps
    || state.mutationsSincePlanCheck - state.nudgedAt < PLAN_NUDGE_STEP) return undefined;
  state.nudgedAt = state.mutationsSincePlanCheck;
  return { kind: "update" };
}
