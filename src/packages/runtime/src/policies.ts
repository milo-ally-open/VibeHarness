import type {
  AgentContext,
  CompactionLifecycleEvent,
  CompactionPolicy,
  CompactionRequest,
  ContextManager,
  Session,
} from "@vibeharness/context";
import type { ConversationMessage, ModelRequest } from "@vibeharness/model";
import type { ModelProvider } from "@vibeharness/model";

/**
 * Applies a compaction policy after the base context manager prepared the turn.
 * The policy sees exactly what the model request would carry, so its estimate is honest.
 *
 * Compaction may call a model, so it needs the run's cancellation: a signal the loop attached to
 * the prepared context wins, otherwise the run-level signal passed by the runtime is forwarded.
 */
export class CompactingContextManager implements ContextManager {
  readonly #inner: ContextManager;
  readonly #policy: CompactionPolicy;
  readonly #signal: AbortSignal | undefined;
  readonly #provider: ModelProvider | undefined;

  constructor(inner: ContextManager, policy: CompactionPolicy, signal?: AbortSignal, provider?: ModelProvider) {
    this.#inner = inner;
    this.#policy = policy;
    this.#signal = signal;
    this.#provider = provider;
  }

  async prepare(input: AgentContext): Promise<AgentContext> {
    const prepared = await this.#inner.prepare(input);
    const signal = prepared.signal ?? this.#signal;
    const onCompaction = prepared.onCompaction ?? input.onCompaction;
    const compactionId = globalThis.crypto.randomUUID();
    const request: CompactionRequest = {
      session: prepared.session,
      messages: prepared.messages,
      instructions: prepared.instructions,
      tools: prepared.tools,
      compactionId,
      ...(prepared.model === undefined ? {} : { model: prepared.model }),
      ...(this.#provider === undefined ? {} : { provider: this.#provider }),
      ...(signal === undefined ? {} : { signal }),
      ...(onCompaction === undefined ? {} : { onCompaction }),
    };
    if (!(await this.#policy.shouldCompact(request))) return prepared;
    return { ...prepared, messages: await this.#policy.compact(request) };
  }
}

export interface OverflowCompactionOptions {
  readonly compactionId?: string;
  readonly onCompaction?: (event: CompactionLifecycleEvent) => void;
}

/**
 * What a single retry should send after the provider reported a context overflow, or `undefined`
 * when the conversation cannot be made to fit and the provider error must surface unchanged.
 * `MeteredModelProvider` calls this at most once per model call, and the replacement applies to
 * that call only: the loop keeps its own message list, so a later turn may overflow and compact
 * again.
 */
export interface OverflowCompactor {
  compact(
    request: ModelRequest,
    signal?: AbortSignal,
    options?: OverflowCompactionOptions,
  ): Promise<readonly ConversationMessage[] | undefined>;
}

/**
 * Turns a {@link CompactionPolicy} into an {@link OverflowCompactor}.
 *
 * `shouldCompact` is deliberately not consulted: the provider already proved the prompt does not
 * fit, so the policy's own estimate cannot override a real failure. The session is resolved
 * lazily because a run only pays for that lookup when an overflow actually happens.
 */
export class PolicyOverflowCompactor implements OverflowCompactor {
  readonly #policy: CompactionPolicy;
  readonly #session: () => Promise<Session>;
  readonly #provider: (() => ModelProvider) | undefined;

  constructor(policy: CompactionPolicy, session: () => Promise<Session>, provider?: () => ModelProvider) {
    this.#policy = policy;
    this.#session = session;
    this.#provider = provider;
  }

  async compact(
    request: ModelRequest,
    signal?: AbortSignal,
    options?: OverflowCompactionOptions,
  ): Promise<readonly ConversationMessage[] | undefined> {
    const session = await this.#session();
    const compaction: CompactionRequest = {
      session,
      messages: request.messages,
      ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
      ...(request.tools === undefined ? {} : { tools: request.tools }),
      ...(request.model === undefined ? {} : { model: request.model }),
      ...(this.#provider === undefined ? {} : { provider: this.#provider() }),
      ...(signal === undefined ? {} : { signal }),
      ...(options?.compactionId === undefined ? {} : { compactionId: options.compactionId }),
      ...(options?.onCompaction === undefined ? {} : { onCompaction: options.onCompaction }),
    };
    return this.#policy.compact(compaction);
  }
}
