import type { ConversationMessage, SessionStore } from "@vibeharness/sdk";
import type { PersistentSessionGoal } from "./sessions.js";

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
  goal?: PersistentSessionGoal,
): Promise<void> {
  const session = await sessions.getOrCreate(sessionId);
  const lastModeNote = [...session.messages].reverse().find(isSessionModeContextNote);
  if (lastModeNote?.metadata?.mode === mode
    && lastModeNote.metadata?.isSubagentSession === isSubagentSession
    && lastModeNote.metadata?.goalUpdatedAt === (mode === "goal" ? goal?.updatedAt : undefined)) return;
  const instructions = mode === "goal" && isSubagentSession
    ? "Goal mode is active for this child session. Complete the assigned goal autonomously within this role's tool scope. If update_plan is available, keep its ordered steps current. Never claim completion without evidence; finish with completed work, verification, and any real blocker."
    : mode === "goal" && goal
      ? [
        MODE_INSTRUCTIONS.goal,
        `Durable user objective (preserve its scope and constraints): ${goal.objective}`,
        `Current goal status: ${goal.status}.`,
        ...(goal.progress ? [`Recorded progress: ${goal.progress}`] : []),
        ...(goal.evidence?.length ? [`Previously recorded evidence:\n${goal.evidence.map((item) => `- ${item}`).join("\n")}`] : []),
        ...(goal.status === "complete"
          ? ["This durable goal is complete. Do not reopen or continue it unless the user explicitly resumes it or sets a new goal."]
          : goal.status === "paused"
            ? ["This durable goal is paused. Do not continue its work until the user explicitly resumes it."]
            : goal.status === "blocked"
              ? ["This durable goal is blocked. Do not repeat attempts until the blocking dependency changes or the user resumes it."]
              : ["After each meaningful work segment, call update_goal with accurate progress and evidence. Mark complete only after the full objective is verified; if blocked, give the concrete dependency. If meaningful work remains, keep the goal active and continue within the configured Agent Architecture limits."]),
      ].join(" ")
      : mode === "goal"
        ? [MODE_INSTRUCTIONS.goal, "No durable goal is set yet. Treat the next user task as the goal, then record it through the goal command before continuing."]
        : MODE_INSTRUCTIONS[mode];
  await sessions.append(sessionId, {
    role: "developer",
    content: `Runtime context: [mode] ${mode} (supersedes earlier mode notes):\n${instructions}`,
    metadata: {
      [CONTEXT_NOTE_KIND]: CONTEXT_NOTE_TYPE,
      mode,
      isSubagentSession,
      ...(mode === "goal" && goal ? { goalUpdatedAt: goal.updatedAt } : {}),
    },
  });
}
