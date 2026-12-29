import type { PersistentSessionGoal } from "@vibeharness/agent";
import { ProviderError } from "@vibeharness/model";
import { createHash } from "node:crypto";

/** Repeated commands may print timestamps or other volatile output without doing new work. */
export function goalWorkFingerprint(tool: string, input: unknown, result: string): string {
  return createHash("sha256")
    .update(JSON.stringify([tool, input, tool === "exec" ? null : result]))
    .digest("hex");
}

/** Bound recovery across runs after the provider's own retry policy has finished. */
export const MAX_GOAL_PROVIDER_RECOVERIES = 2;

export function goalProviderRecoveryDelay(
  error: unknown,
  goal: PersistentSessionGoal | undefined,
  attempts: number,
  hasQueuedPrompts: boolean,
): number | undefined {
  if (!(error instanceof ProviderError) || !error.retryable || goal?.status !== "active"
    || hasQueuedPrompts || attempts >= MAX_GOAL_PROVIDER_RECOVERIES) return undefined;
  return 1_000 * 2 ** attempts;
}

/** A new evidence entry can demonstrate progress. Reworded status text cannot. */
export function shouldContinueGoalSegment(
  previous: PersistentSessionGoal | undefined,
  next: PersistentSessionGoal | undefined,
  hasQueuedPrompts: boolean,
  seenEvidence?: ReadonlySet<string>,
): boolean {
  if (next?.status !== "active" || hasQueuedPrompts) return false;
  const previousEvidence = seenEvidence ?? new Set(previous?.evidence ?? []);
  return (next.evidence ?? []).some((entry) => !previousEvidence.has(entry));
}

/** Allow a few recovery turns when the model finishes without updating the goal. */
export const MAX_STALLED_GOAL_SEGMENTS = 3;

export function decideGoalContinuation(
  previous: PersistentSessionGoal | undefined,
  next: PersistentSessionGoal | undefined,
  hasQueuedPrompts: boolean,
  stalledSegments: number,
  hasNewToolWork = false,
  seenEvidence?: ReadonlySet<string>,
): { action: "stop" | "continue" | "pause"; stalledSegments: number } {
  if (next?.status !== "active" || hasQueuedPrompts) return { action: "stop", stalledSegments };
  const progressed = hasNewToolWork || shouldContinueGoalSegment(previous, next, false, seenEvidence);
  const stalled = progressed ? 0 : stalledSegments + 1;
  return { action: stalled >= MAX_STALLED_GOAL_SEGMENTS ? "pause" : "continue", stalledSegments: stalled };
}

export function goalContinuationMessage(goal: PersistentSessionGoal, stalledSegments = 0): string {
  return [
    "Continue the durable session goal below. This is an internal workflow continuation, not a new user request.",
    `Objective: ${goal.objective}`,
    ...(goal.progress ? [`Recorded progress: ${goal.progress}`] : []),
    ...(goal.evidence?.length ? [`Verified evidence so far:\n${goal.evidence.map((item) => `- ${item}`).join("\n")}`] : []),
    "Inspect the current workspace and session state, choose the next meaningful step, and continue only within the remaining configured workflow budget.",
    "Do not end the turn with a status report or a proposed next step while actionable work remains. Execute the next step now. Call update_goal with progress and evidence before finishing. Mark complete only with concrete verification evidence; use blocked only for a real dependency.",
    ...(stalledSegments ? [
      `Recovery attempt ${stalledSegments}: the previous turn ended without new recorded progress or new successful tool work. Recheck the full objective and existing results. Identify the next unfinished criterion, take an actionable step, and verify it. If an external dependency prevents all useful work, record it with update_goal blocked.`,
    ] : []),
  ].join("\n\n");
}
