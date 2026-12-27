type PlanReplyMessage = {
  readonly role: string;
  readonly content: string;
  readonly createdAt?: string;
  readonly toolCalls?: readonly unknown[];
};

type PlanReplyTurn = {
  readonly mode?: "default" | "plan" | "goal" | "learn";
  readonly startedAt?: string;
};

/** Keep the original user intent and the complete reviewed plan in the new execution chat. */
export function buildPlanHandoffPrompt(originalRequest: string | undefined, approvedPlan: string): string {
  return [
    "Implement the approved plan below. Preserve the original request and constraints, verify each acceptance criterion, and report concrete evidence.",
    originalRequest?.trim()
      ? `Original request:\n${originalRequest.trim()}`
      : "Original request: See the approved plan.",
    `Approved plan:\n${approvedPlan.trim()}`,
  ].join("\n\n");
}

/** Find the final assistant message belonging to the latest plan-mode turn. */
export function latestPlanReplyMessageIndex(
  messages: readonly PlanReplyMessage[],
  turns: readonly PlanReplyTurn[],
): number {
  let planTurnIndex = -1;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index]?.mode === "plan") {
      planTurnIndex = index;
      break;
    }
  }
  if (planTurnIndex < 0) return -1;

  const runStart = parseTimestamp(turns[planTurnIndex]?.startedAt);
  const nextRunStart = turns.slice(planTurnIndex + 1)
    .map((turn) => parseTimestamp(turn.startedAt))
    .find((timestamp) => timestamp !== undefined && (runStart === undefined || timestamp > runStart));
  let targetUserMessageIndex = runStart === undefined
    ? userMessageIndexAtOrdinal(messages, planTurnIndex)
    : messages.findIndex((message) => message.role === "user"
      && isWithinRun(message.createdAt, runStart, nextRunStart));
  // The user message can be persisted immediately before the run journal starts.
  if (runStart !== undefined) {
    let preceding = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      const timestamp = parseTimestamp(message?.createdAt);
      if (message?.role === "user" && timestamp !== undefined && timestamp <= runStart) {
        preceding = index;
        break;
      }
    }
    if (preceding >= 0 && (targetUserMessageIndex < 0
      || !messages.slice(preceding + 1, targetUserMessageIndex).some((message) => message.role === "assistant"))) {
      targetUserMessageIndex = preceding;
    }
  }
  if (targetUserMessageIndex < 0) return -1;

  let replyIndex = -1;
  for (let index = targetUserMessageIndex + 1; index < messages.length; index += 1) {
    const message = messages[index];
    const messageTime = parseTimestamp(message?.createdAt);
    if (nextRunStart !== undefined && messageTime !== undefined && messageTime >= nextRunStart) break;
    if (message?.role === "user" && nextRunStart === undefined && runStart === undefined) break;
    if (message?.role === "assistant" && !message.toolCalls?.length && message.content.trim()) replyIndex = index;
  }
  return replyIndex;
}

function userMessageIndexAtOrdinal(
  messages: readonly PlanReplyMessage[],
  ordinal: number,
): number {
  let userOrdinal = 0;
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.role !== "user") continue;
    if (userOrdinal === ordinal) return index;
    userOrdinal += 1;
  }
  return -1;
}

function parseTimestamp(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function isWithinRun(
  value: string | undefined,
  start: number,
  end: number | undefined,
): boolean {
  const timestamp = parseTimestamp(value);
  return timestamp !== undefined && timestamp >= start && (end === undefined || timestamp < end);
}
