import type { PersistentSessionGoal } from "@vibeharness/agent";

/** Continue only when the durable goal is still active and the last segment recorded progress. */
export function shouldContinueGoalSegment(
  previous: PersistentSessionGoal | undefined,
  next: PersistentSessionGoal | undefined,
  hasQueuedPrompts: boolean,
): boolean {
  if (next?.status !== "active" || hasQueuedPrompts) return false;
  const before = {
    objective: previous?.objective,
    status: previous?.status,
    progress: previous?.progress,
    evidence: previous?.evidence,
    stopReason: previous?.stopReason,
  };
  const after = {
    objective: next.objective,
    status: next.status,
    progress: next.progress,
    evidence: next.evidence,
    stopReason: next.stopReason,
  };
  return JSON.stringify(before) !== JSON.stringify(after);
}

export function goalContinuationMessage(goal: PersistentSessionGoal): string {
  return [
    "Continue the durable session goal below. This is an internal workflow continuation, not a new user request.",
    `Objective: ${goal.objective}`,
    ...(goal.progress ? [`Recorded progress: ${goal.progress}`] : []),
    ...(goal.evidence?.length ? [`Verified evidence so far:\n${goal.evidence.map((item) => `- ${item}`).join("\n")}`] : []),
    "Inspect the current workspace and session state, choose the next meaningful step, and continue only within the remaining configured workflow budget.",
    "After the next meaningful segment, update the durable goal. Mark complete only with concrete verification evidence; use blocked only for a real dependency.",
  ].join("\n\n");
}
