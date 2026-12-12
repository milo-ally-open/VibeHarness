import { definePlugin } from "@vibeharness/system";
import { SessionStoreToken, type Session, type SessionStore } from "@vibeharness/context";
import type { ConversationMessage } from "@vibeharness/model";

class InMemorySessionStore implements SessionStore {
  readonly #sessions = new Map<string, Session>();

  async get(sessionId: string): Promise<Session | undefined> {
    return this.#sessions.get(sessionId);
  }

  async getOrCreate(sessionId: string): Promise<Session> {
    const existing = this.#sessions.get(sessionId);
    if (existing) return existing;
    const now = new Date();
    const created: Session = Object.freeze({ id: sessionId, createdAt: now, updatedAt: now, messages: [] });
    this.#sessions.set(sessionId, created);
    return created;
  }

  async append(sessionId: string, message: ConversationMessage): Promise<Session> {
    const session = await this.getOrCreate(sessionId);
    const updated: Session = Object.freeze({
      ...session,
      updatedAt: new Date(),
      messages: Object.freeze([...session.messages, Object.freeze({ ...message })]),
    });
    this.#sessions.set(sessionId, updated);
    return updated;
  }
}

export const sessionStorePlugin = definePlugin({
  name: "@vibeharness/vibe-coder-agent.sessions",
  version: "0.1.0",
  provides: [SessionStoreToken],
}, (context) => {
  context.provide(SessionStoreToken, new InMemorySessionStore());
});
