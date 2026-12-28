import { expect, test } from "bun:test";
import type { Session, SessionStore } from "@vibeharness/sdk";
import { ensureSessionModeContext, isSessionModeContextNote, projectSessionModeContext } from "./sessionModeContext.js";

function memorySessions(): SessionStore {
  const sessions = new Map<string, Session>();
  return {
    async get(sessionId) {
      return sessions.get(sessionId);
    },
    async getOrCreate(sessionId) {
      const current = sessions.get(sessionId);
      if (current) return current;
      const now = new Date();
      const session: Session = { id: sessionId, createdAt: now, updatedAt: now, messages: [] };
      sessions.set(sessionId, session);
      return session;
    },
    async append(sessionId, message) {
      const current = await this.getOrCreate(sessionId);
      const next: Session = {
        ...current,
        updatedAt: new Date(),
        messages: [...current.messages, message],
      };
      sessions.set(sessionId, next);
      return next;
    },
    async setPlan(sessionId, plan) {
      const current = await this.getOrCreate(sessionId);
      const next: Session = { ...current, ...(plan === undefined ? {} : { plan }) };
      sessions.set(sessionId, next);
      return next;
    },
  };
}

test("persists one hidden mode note and replaces it when the session mode changes", async () => {
  const sessions = memorySessions();

  await ensureSessionModeContext(sessions, "mode-session", "plan");
  await ensureSessionModeContext(sessions, "mode-session", "plan");
  await ensureSessionModeContext(sessions, "mode-session", "goal");
  await ensureSessionModeContext(sessions, "mode-session", "learn");
  await ensureSessionModeContext(sessions, "mode-session", "default");
  const session = await sessions.get("mode-session");

  expect(session?.messages).toHaveLength(4);
  expect(session?.messages.every(isSessionModeContextNote)).toBe(true);
  expect(session?.messages[0]?.content).toContain("final assistant response");
  expect(session?.messages[1]?.content).toContain("update_plan");
  expect(session?.messages[2]?.content).toContain("distill_skill");
  expect(session?.messages[3]?.content).toContain("Earlier plan, goal, or learn mode instructions are superseded");
});

test("keeps the child goal contract separate from the root admit workflow", async () => {
  const sessions = memorySessions();
  await ensureSessionModeContext(sessions, "child-session", "goal", true);
  const note = (await sessions.get("child-session"))?.messages[0];

  expect(note?.content).toContain("assigned goal autonomously");
  expect(note?.content).not.toContain("Start by calling admit");
});

test("refreshes goal instructions when the durable goal changes", async () => {
  const sessions = memorySessions();
  const initial = {
    objective: "Migrate the API and verify it.",
    status: "active" as const,
    updatedAt: "2026-12-23T00:00:00.000Z",
  };
  await ensureSessionModeContext(sessions, "goal-session", "goal", false, initial);
  await ensureSessionModeContext(sessions, "goal-session", "goal", false, initial);
  await ensureSessionModeContext(sessions, "goal-session", "goal", false, {
    ...initial,
    progress: "API migrated; verification remains.",
    updatedAt: "2026-12-23T00:01:00.000Z",
  });
  const session = await sessions.get("goal-session");
  expect(session?.messages).toHaveLength(2);
  expect(session?.messages[0]?.content).toContain(initial.objective);
  expect(session?.messages[1]?.content).toContain("API migrated; verification remains.");
});

test("projects only the latest mode note without changing the stored transcript", async () => {
  const sessions = memorySessions();
  await ensureSessionModeContext(sessions, "session", "plan");
  await sessions.append("session", { role: "user", content: "Implement the feature." });
  await ensureSessionModeContext(sessions, "session", "goal", false, {
    objective: "Implement the feature.", status: "active", updatedAt: "2026-12-23T00:00:00.000Z",
  });
  await sessions.append("session", { role: "developer", content: "Keep this instruction." });
  await ensureSessionModeContext(sessions, "session", "goal", false, {
    objective: "Implement the feature.", status: "active", progress: "Tests passed.",
    updatedAt: "2026-12-23T00:01:00.000Z",
  });
  const messages = (await sessions.get("session"))!.messages;
  const projected = projectSessionModeContext(messages);
  expect(messages).toHaveLength(5);
  expect(projected).toEqual([messages[1]!, messages[3]!, messages[4]!]);
  expect(projected.filter(isSessionModeContextNote)).toHaveLength(1);
  expect(projectSessionModeContext([])).toEqual([]);
});
