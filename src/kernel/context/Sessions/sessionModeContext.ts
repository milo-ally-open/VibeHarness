import type { ConversationMessage, SessionStore } from "@vibeharness/sdk";

export type SessionMode = "default" | "plan" | "goal";

const CONTEXT_NOTE_KIND = "vibeharness.context-note";
const CONTEXT_NOTE_TYPE = "session-mode";

const MODE_INSTRUCTIONS: Readonly<Record<SessionMode, string>> = {
  default: "Default mode is active. Earlier plan or goal mode instructions are superseded.",
  plan: [
    "Plan mode is active for this session.",
    "Investigate the request with read-only tools and then present a complete, actionable implementation plan as the final assistant response in this chat.",
    "Do not create or edit workspace files, execute commands, delegate work, or implement the requested change. Do not create a separate plan document or ask the user to confirm a file. Finish by replying with the plan text directly.",
    "The final Markdown plan must state the goal, verified current state, ordered implementation steps with concrete file paths, risks, and verification steps. Clearly distinguish observed facts from assumptions.",
  ].join(" "),
  goal: [
    "Goal mode is active for this session. Keep working autonomously toward the user's goal across multiple steps until it is fully done.",
    "Start by calling admit to declare the task shape, then call update_plan with concise ordered steps and keep it current as work progresses.",
    "Track progress through the configured workflow gates and continue autonomously until the goal is complete. Use workspace and delegation tools when useful. Never weaken a failing test. Never claim completion without evidence. If a decision truly needs the user, state what is done, what remains, and the decision needed.",
  ].join(" "),
};

export function isSessionModeContextNote(message: ConversationMessage): boolean {
  return message.metadata?.[CONTEXT_NOTE_KIND] === CONTEXT_NOTE_TYPE;
}

export async function ensureSessionModeContext(
  sessions: SessionStore,
  sessionId: string,
  mode: SessionMode,
  isSubagentSession = false,
): Promise<void> {
  const session = await sessions.getOrCreate(sessionId);
  const lastModeNote = [...session.messages].reverse().find(isSessionModeContextNote);
  if (lastModeNote?.metadata?.mode === mode
    && lastModeNote.metadata?.isSubagentSession === isSubagentSession) return;
  const instructions = mode === "goal" && isSubagentSession
    ? "Goal mode is active for this child session. Complete the assigned goal autonomously within this role's tool scope. If update_plan is available, keep its ordered steps current. Never claim completion without evidence; finish with completed work, verification, and any real blocker."
    : MODE_INSTRUCTIONS[mode];
  await sessions.append(sessionId, {
    role: "developer",
    content: `Runtime context: [mode] ${mode} (supersedes earlier mode notes):\n${instructions}`,
    metadata: {
      [CONTEXT_NOTE_KIND]: CONTEXT_NOTE_TYPE,
      mode,
      isSubagentSession,
    },
  });
}
