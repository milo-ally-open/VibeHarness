import { definePlugin } from "@vibeharness/system";
import type { PluginDefinition } from "@vibeharness/system";
import { SessionStoreToken } from "@vibeharness/context";
import type { Session, SessionPlan, SessionStore } from "@vibeharness/context";
import type { ConversationMessage } from "@vibeharness/model";

/** In-memory, copy-on-write session store. Swap it for a persistent store behind the same token. */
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

  async setPlan(sessionId: string, plan: SessionPlan | undefined): Promise<Session> {
    const session = await this.getOrCreate(sessionId);
    const { plan: previousPlan, ...withoutPlan } = session;
    void previousPlan;
    const updated: Session = Object.freeze(plan === undefined ? {
      ...withoutPlan,
      updatedAt: new Date(),
    } : {
      ...session,
      updatedAt: new Date(),
      plan: Object.freeze({
        ...plan,
        steps: Object.freeze(plan.steps.map((step) => Object.freeze({ ...step }))),
      }),
    });
    this.#sessions.set(sessionId, updated);
    return updated;
  }
}

export interface DefaultSessionStoreOptions {
  readonly name: string;
  readonly version: string;
}

export function createSessionStore(options: DefaultSessionStoreOptions): PluginDefinition {
  return definePlugin({
    name: options.name,
    version: options.version,
    provides: [SessionStoreToken],
  }, (context) => {
    context.provide(SessionStoreToken, new InMemorySessionStore());
  });
}
