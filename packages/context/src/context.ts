import type { ServiceToken } from "@vibeharness/system";
import { createServiceToken } from "@vibeharness/system";
import type { ConversationMessage, ModelToolSpec } from "@vibeharness/model";

export interface Session {
  readonly id: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly messages: readonly ConversationMessage[];
}

export interface SessionStore {
  get(sessionId: string): Promise<Session | undefined>;
  getOrCreate(sessionId: string): Promise<Session>;
  append(sessionId: string, message: ConversationMessage): Promise<Session>;
}

export interface TokenCounter {
  count(messages: readonly ConversationMessage[]): number;
}

export interface ContextCompactor {
  compact(messages: readonly ConversationMessage[], targetTokens: number): Promise<readonly ConversationMessage[]>;
}

export interface AgentContext {
  readonly session: Session;
  readonly messages: readonly ConversationMessage[];
  readonly instructions: string;
  readonly tools: readonly ModelToolSpec[];
  readonly model?: string;
  readonly signal?: AbortSignal;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ContextManager {
  prepare(context: AgentContext): AgentContext | Promise<AgentContext>;
}

export interface MemoryStore {
  search(query: string, limit?: number): Promise<readonly string[]>;
  remember(value: string): Promise<void>;
}

export const SessionStoreToken: ServiceToken<SessionStore> = createServiceToken("context.session-store");
export const ContextManagerToken: ServiceToken<ContextManager> = createServiceToken("context.manager");
