import type { ServiceToken } from "@vibeharness/system";
import { createServiceToken } from "@vibeharness/system";
import type { ConversationMessage, ModelProvider, ModelToolSpec, Usage } from "@vibeharness/model";

export type SessionPlanStepStatus = "pending" | "in_progress" | "completed" | "cancelled";

export interface SessionPlanStep {
  readonly title: string;
  readonly status: SessionPlanStepStatus;
}

export interface SessionPlan {
  readonly steps: readonly SessionPlanStep[];
  readonly explanation?: string;
}

export interface Session {
  readonly id: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly messages: readonly ConversationMessage[];
  readonly plan?: SessionPlan;
}

export interface SessionStore {
  get(sessionId: string): Promise<Session | undefined>;
  getOrCreate(sessionId: string): Promise<Session>;
  append(sessionId: string, message: ConversationMessage): Promise<Session>;
  setPlan(sessionId: string, plan: SessionPlan | undefined): Promise<Session>;
}

export interface TokenCounter {
  count(messages: readonly ConversationMessage[]): number;
}

/**
 * @deprecated Legacy fixed-target compaction signature, kept for backwards compatibility.
 * Use `CompactionPolicy` instead: register it under `CompactionPolicyToken` and let the loop
 * decide via `shouldCompact` before calling `compact`.
 */
export interface ContextCompactor {
  compact(messages: readonly ConversationMessage[], targetTokens: number): Promise<readonly ConversationMessage[]>;
}

export type CompactionLifecycleEvent =
  | {
      readonly type: "compaction_started";
      readonly compactionId: string;
      readonly providerId?: string;
      readonly model?: string;
    }
  | {
      readonly type: "compaction_completed";
      readonly compactionId: string;
      readonly status: "completed" | "failed" | "interrupted";
      readonly mode?: "provider" | "summary";
      readonly providerId?: string;
      readonly model?: string;
      readonly error?: string;
    };

export interface AgentContext {
  readonly session: Session;
  readonly messages: readonly ConversationMessage[];
  readonly instructions: string;
  readonly tools: readonly ModelToolSpec[];
  readonly model?: string;
  readonly signal?: AbortSignal;
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** Live compaction lifecycle observer for preflight context preparation. */
  readonly onCompaction?: (event: CompactionLifecycleEvent) => void;
}

/**
 * Everything a compaction policy may look at. `instructions` and `tools` mirror what the
 * upcoming model request would carry, so a policy can estimate the real prompt size.
 */
export interface CompactionRequest {
  readonly session: Session;
  readonly messages: readonly ConversationMessage[];
  readonly instructions?: string;
  readonly tools?: readonly ModelToolSpec[];
  readonly model?: string;
  /** Runtime-metered provider used by compaction to account for usage and budgets. */
  readonly provider?: ModelProvider;
  /**
   * Cancellation for the run. Compaction may call a model, so a policy should forward this
   * signal to that call; absent means the policy is not expected to observe cancellation.
   */
  readonly signal?: AbortSignal;
  /** Observe billed usage from compaction-only provider calls. */
  readonly onUsage?: (usage: Usage) => void | Promise<void>;
  /** Correlation id shared between live compaction events and durable journal records. */
  readonly compactionId?: string;
  /** Live compaction lifecycle observer. */
  readonly onCompaction?: (event: CompactionLifecycleEvent) => void;
}

/**
 * Conversation compaction as a policy, not a fixed algorithm. The loop asks `shouldCompact`
 * before a model call (or when a provider reports context overflow) and replaces the message
 * list with whatever `compact` returns. The returned list must already be sendable to the
 * provider and should keep the recent turns the loop still needs. A policy may call its own
 * model, but that call is outside the runtime's provider usage meter and token budget unless the
 * policy explicitly meters it itself.
 */
export interface CompactionPolicy {
  shouldCompact(input: CompactionRequest): boolean | Promise<boolean>;
  compact(input: CompactionRequest): Promise<readonly ConversationMessage[]>;
  /** Optional proactive compaction hook; policies own thresholds, scheduling, and adoption. */
  warmup?(input: CompactionWarmupRequest): Promise<void>;
}

export interface CompactionWarmupRequest extends CompactionRequest {
  readonly usage: Usage;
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
export const CompactionPolicyToken: ServiceToken<CompactionPolicy> = createServiceToken("context.compaction-policy");
