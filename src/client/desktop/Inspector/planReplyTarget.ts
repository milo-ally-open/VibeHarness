type PlanReplyMessage = {
  readonly role: string;
  readonly content: string;
};

type PlanReplyTurn = {
  readonly mode?: "default" | "plan" | "goal";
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

  let userOrdinal = 0;
  let targetUserMessageIndex = -1;
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.role !== "user") continue;
    if (userOrdinal === planTurnIndex) {
      targetUserMessageIndex = index;
      break;
    }
    userOrdinal += 1;
  }
  if (targetUserMessageIndex < 0) return -1;

  for (let index = targetUserMessageIndex + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (message?.role === "user") return -1;
    if (message?.role === "assistant" && message.content.trim()) return index;
  }
  return -1;
}
