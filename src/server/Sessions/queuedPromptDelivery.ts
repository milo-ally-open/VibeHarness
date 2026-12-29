import type { ConversationMessage } from "@vibeharness/model";

/** A previous identical message must never acknowledge a newly queued prompt. */
export function isQueuedPromptRecorded(
  messages: readonly ConversationMessage[],
  previousCount: number,
  role: "user" | "developer",
  text: string,
): boolean {
  return messages.slice(previousCount).some((message) => message.role === role && message.content === text);
}
