type PlanReplyMessage = {
  readonly role: string;
  readonly content: string;
  readonly createdAt?: string;
};

type PlanReplyTurn = {
  readonly mode?: "default" | "plan" | "goal";
  readonly startedAt?: string;
};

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
  const targetUserMessageIndex = runStart === undefined
    ? userMessageIndexAtOrdinal(messages, planTurnIndex)
    : messages.findIndex((message) => message.role === "user"
      && isWithinRun(message.createdAt, runStart, nextRunStart));
  if (targetUserMessageIndex < 0) return -1;

  for (let index = targetUserMessageIndex + 1; index < messages.length; index += 1) {
    const message = messages[index];
    const messageTime = parseTimestamp(message?.createdAt);
    if (nextRunStart !== undefined && message?.role === "user"
      && messageTime !== undefined
      && messageTime >= nextRunStart) return -1;
    if (message?.role === "assistant" && message.content.trim()) return index;
  }
  return -1;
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
