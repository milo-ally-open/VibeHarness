import { BudgetExceededError } from "@vibeharness/system";
import type { BudgetReason, RunBudget as RunBudgetView, TurnBudgetLimits } from "@vibeharness/loop";
import { classifyProviderError, RETRYABLE_KINDS } from "@vibeharness/model";
import { CompactionUnavailableError } from "@vibeharness/model";
import type {
  ConversationMessage,
  ModelFallbackCandidate,
  ModelEvent,
  ModelCompactionResult,
  ModelInfo,
  ModelProvider,
  ModelRequest,
  ModelRequestOptions,
  ProviderPolicy,
  ModelFallbackPolicy,
  ProviderErrorKind,
  Usage,
} from "@vibeharness/model";
import type { OverflowCompactor } from "./policies.js";

/** Accumulates provider-reported usage for one run. Cache fields keep "not reported" distinct from zero. */
export class UsageMeter {
  #inputTokens = 0;
  #outputTokens = 0;
  #cacheReadTokens = 0;
  #cacheWriteTokens = 0;
  #sawCacheRead = false;
  #sawCacheWrite = false;

  add(usage: Usage): void {
    this.#inputTokens += usage.inputTokens;
    this.#outputTokens += usage.outputTokens;
    if (usage.cacheReadTokens !== undefined) {
      this.#cacheReadTokens += usage.cacheReadTokens;
      this.#sawCacheRead = true;
    }
    if (usage.cacheWriteTokens !== undefined) {
      this.#cacheWriteTokens += usage.cacheWriteTokens;
      this.#sawCacheWrite = true;
    }
  }

  get totalTokens(): number {
    return this.#inputTokens
      + this.#cacheReadTokens
      + this.#cacheWriteTokens
      + this.#outputTokens;
  }

  snapshot(): Usage {
    return {
      inputTokens: this.#inputTokens,
      outputTokens: this.#outputTokens,
      ...(this.#sawCacheRead ? { cacheReadTokens: this.#cacheReadTokens } : {}),
      ...(this.#sawCacheWrite ? { cacheWriteTokens: this.#cacheWriteTokens } : {}),
    };
  }
}

export interface BudgetReport {
  readonly reason: BudgetReason;
  readonly used: number;
  readonly limit: number;
}

/**
 * Per-run spending limits. Accounting lives here so loops never have to trust their own counters;
 * enforcement happens at model-call and tool-call boundaries.
 */
export class RunBudget implements RunBudgetView {
  readonly limits: TurnBudgetLimits;
  readonly #meter: UsageMeter;
  readonly #startedAt = Date.now();
  #toolCalls = 0;

  constructor(limits: TurnBudgetLimits, meter: UsageMeter) {
    this.limits = limits;
    this.#meter = meter;
  }

  get usedTokens(): number {
    return this.#meter.totalTokens;
  }

  get usedToolCalls(): number {
    return this.#toolCalls;
  }

  countToolCall(): void {
    this.#toolCalls += 1;
  }

  exhausted(): BudgetReason | undefined {
    return this.describe()?.reason;
  }

  describe(): BudgetReport | undefined {
    const { maxTokens, maxToolCalls, deadlineMs } = this.limits;
    if (maxTokens != null && this.usedTokens >= maxTokens) {
      return { reason: "tokens", used: this.usedTokens, limit: maxTokens };
    }
    if (maxToolCalls != null && this.#toolCalls >= maxToolCalls) {
      return { reason: "tool_calls", used: this.#toolCalls, limit: maxToolCalls };
    }
    if (deadlineMs != null) {
      const elapsed = Date.now() - this.#startedAt;
      if (elapsed >= deadlineMs) return { reason: "deadline", used: elapsed, limit: deadlineMs };
    }
    return undefined;
  }
}

/** Read through a helper: the answer must be re-read after every `await`, never narrowed once. */
function cancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Waits before a retry. Returns false when the run was cancelled, so cancellation is never held
 * up by the retry ladder and the caller surfaces the original provider error instead.
 */
async function pause(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  if (cancelled(signal)) return false;
  if (ms <= 0) return true;
  if (signal === undefined) {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
    return true;
  }
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      resolve(false);
    };
    timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Retry policy input is host supplied, so keep the total provider calls bounded. */
const MAX_PROVIDER_ATTEMPTS = 8;
export const MAX_MODEL_FALLBACK_HOPS = 2;
export const MODEL_FALLBACK_WALL_CLOCK_MS = 45_000;
const MAX_FALLBACK_RUNS = 128;

function normalizeAttempts(attempts: number | undefined): number {
  if (attempts === undefined || !Number.isFinite(attempts)) return 1;
  return Math.min(MAX_PROVIDER_ATTEMPTS, Math.max(1, Math.trunc(attempts)));
}

/**
 * Wraps the provider the loop sees: every reported `usage` event is counted, and a spent budget
 * stops the run at the next model call even when the loop never consults it.
 *
 * The wrapper is also where `ProviderPolicy` becomes behaviour: `retry` re-calls the provider for
 * clean transient failures, and `overflow: "compact"` summarizes the conversation once and retries
 * the call. Both paths refuse to retry after output was streamed, because the loop has already
 * seen it and a second attempt would duplicate the content.
 */
export class MeteredModelProvider implements ModelProvider {
  readonly id: string;
  readonly #inner: ModelProvider;
  readonly #meter: UsageMeter;
  readonly #budget: RunBudget | undefined;
  readonly #policy: ProviderPolicy | undefined;
  readonly #overflow: OverflowCompactor | undefined;
  readonly #retryWait: (ms: number, signal: AbortSignal | undefined) => Promise<boolean>;
  readonly #fallbackPolicy: ModelFallbackPolicy | undefined;
  readonly #fallbackRuns = new Map<string, {
    readonly startedAt: number;
    readonly triedModels: Set<string>;
    hops: number;
  }>();

  constructor(
    inner: ModelProvider,
    meter: UsageMeter,
    budget?: RunBudget,
    policy?: ProviderPolicy,
    overflow?: OverflowCompactor,
    retryWait: (ms: number, signal: AbortSignal | undefined) => Promise<boolean> = pause,
    fallbackPolicy?: ModelFallbackPolicy,
  ) {
    this.id = inner.id;
    this.#inner = inner;
    this.#meter = meter;
    this.#budget = budget;
    this.#policy = policy;
    this.#overflow = overflow;
    this.#retryWait = retryWait;
    this.#fallbackPolicy = fallbackPolicy;
  }

  listModels(): Promise<readonly ModelInfo[]> {
    return this.#inner.listModels();
  }

  resolveModel(modelId: string): Promise<ModelInfo> {
    return this.#inner.resolveModel(modelId);
  }

  getCompactionReplayIdentity(modelId?: string): string | undefined | Promise<string | undefined> {
    return this.#inner.getCompactionReplayIdentity?.(modelId);
  }

  async compact(request: ModelRequest, options?: ModelRequestOptions): Promise<ModelCompactionResult> {
    if (!this.#inner.compact) {
      throw new CompactionUnavailableError();
    }
    const report = this.#budget?.describe();
    if (report) throw new BudgetExceededError(report.reason, report.used, report.limit);
    const result = await this.#inner.compact(request, options);
    if (result.usage) this.#meter.add(result.usage);
    const exhausted = this.#budget?.describe();
    if (exhausted) {
      throw new BudgetExceededError(exhausted.reason, exhausted.used, exhausted.limit);
    }
    return result;
  }

  async *generate(request: ModelRequest, options?: ModelRequestOptions): AsyncIterable<ModelEvent> {
    const attempts = normalizeAttempts(this.#policy?.retry?.attempts);
    const retryKinds = new Set(this.#policy?.retry?.kinds ?? RETRYABLE_KINDS);
    // The one place the overflow policy is read. Only `"compact"` paired with a registered
    // compactor changes behaviour: the default `"error"` (and a host with no compaction policy,
    // which the runtime wires as no compactor) surfaces the classified overflow unchanged.
    const overflow = this.#policy?.overflow === "compact" ? this.#overflow : undefined;
    const signal = options?.signal;
    let current = request;
    let recovered = false;
    const runId = typeof request.metadata?.runId === "string"
      ? request.metadata.runId
      : undefined;
    const fallbackState = this.#fallbackPolicy && runId
      ? this.#fallbackState(runId, request.model)
      : undefined;
    let retryCount = 0;
    for (let attempt = 1; ; attempt += 1) {
      const report = this.#budget?.describe();
      if (report) throw new BudgetExceededError(report.reason, report.used, report.limit);
      let surfacedEvent = false;
      let streamedOutput = false;
      const pendingUsage: Extract<ModelEvent, { type: "usage" }>[] = [];
      let pendingDone: Extract<ModelEvent, { type: "done" }> | undefined;
      const meter = this.#meter;
      const flushUsage = function* (): Generator<ModelEvent, void, unknown> {
        for (const event of pendingUsage.splice(0)) {
          meter.add(event);
          yield event;
        }
      };
      try {
        for await (const event of this.#inner.generate(current, options)) {
          if (event.type !== "usage") yield* flushUsage();
          if (event.type === "text_delta"
            || event.type === "reasoning_delta"
            || event.type === "tool_call_delta"
            || event.type === "tool_call_ready"
            || event.type === "tool_call") {
            streamedOutput = true;
          }
          if (event.type === "usage") {
            pendingUsage.push(event);
            continue;
          }
          if (event.type === "done") {
            pendingDone = event;
            continue;
          }
          surfacedEvent = true;
          yield event;
        }
        if (retryCount > 0) {
          yield {
            type: "provider_retry",
            phase: "recovered",
            attempt,
            maxAttempts: attempts,
          };
        }
        yield* flushUsage();
        if (pendingDone) yield pendingDone;
        return;
      } catch (error) {
        if (streamedOutput) yield* flushUsage();
        const kind = classifyProviderError(error);
        // A thrown overflow means the prompt did not fit: summarize once and retry the call with
        // the compacted messages. `recovered` is the loop guard (a second overflow ends the run
        // instead of compacting forever) and streamed output blocks recovery like any retry.
        // A provider that reports through a yielded `error` event is not recovered here: the loop
        // already received that event, so a silent second attempt would contradict what it saw.
        if (overflow !== undefined
          && kind === "overflow"
          && !surfacedEvent
          && !recovered
          && !cancelled(signal)) {
          recovered = true;
          const compactionId = globalThis.crypto.randomUUID();
          yield {
            type: "compaction_started",
            compactionId,
            providerId: this.id,
            ...(current.model === undefined ? {} : { model: current.model }),
          };
          let compacted: readonly ConversationMessage[] | undefined;
          let mode: "provider" | "summary" | undefined;
          try {
            compacted = await overflow.compact(current, signal, {
              compactionId,
              onCompaction: (event) => {
                if (event.type === "compaction_completed" && event.mode) {
                  mode = event.mode;
                }
              },
            });
          } catch (compactError) {
            const aborted = cancelled(signal)
              || (compactError instanceof Error && compactError.name === "AbortError");
            yield {
              type: "compaction_completed",
              compactionId,
              status: aborted ? "interrupted" : "failed",
              providerId: this.id,
              ...(current.model === undefined ? {} : { model: current.model }),
              error: compactError instanceof Error ? compactError.message : String(compactError),
            };
            // Compaction is a recovery attempt. Keep the provider's classified overflow as the
            // actionable error if a policy itself fails while trying to recover it.
            throw error;
          }
          // An unchanged message list cannot fit where the original did not, and a run cancelled
          // while compaction ran must not pay for another call: both surface the provider error.
          if (compacted !== undefined && compacted !== current.messages && !cancelled(signal)) {
            yield {
              type: "compaction_completed",
              compactionId,
              status: "completed",
              ...(mode === undefined ? {} : { mode }),
              providerId: this.id,
              ...(current.model === undefined ? {} : { model: current.model }),
              messages: compacted,
            };
            current = { ...current, messages: compacted };
            continue;
          }
          yield {
            type: "compaction_completed",
            compactionId,
            status: cancelled(signal) ? "interrupted" : "failed",
            ...(mode === undefined ? {} : { mode }),
            providerId: this.id,
            ...(current.model === undefined ? {} : { model: current.model }),
          };
        }
        const transient = RETRYABLE_KINDS.has(kind) || kind === "server";
        const fallbackEligible = transient || kind === "quota";
        if (streamedOutput || !fallbackEligible) {
          if (retryCount > 0) {
            yield {
              type: "provider_retry",
              phase: "stopped",
              attempt,
              maxAttempts: attempts,
              reason: error instanceof Error ? error.message : String(error),
            };
          }
          throw error;
        }

        if (transient && retryKinds.has(kind) && attempt < attempts) {
          const delays = this.#policy?.retry?.delaysMs ?? [];
          const delay = delays[Math.min(attempt - 1, Math.max(0, delays.length - 1))] ?? 0;
          const safeDelay = Number.isFinite(delay) ? Math.max(0, delay) : 0;
          retryCount += 1;
          yield {
            type: "provider_retry",
            phase: "started",
            attempt: attempt + 1,
            maxAttempts: attempts,
            delayMs: safeDelay,
            reason: error instanceof Error ? error.message : String(error),
          };
          if (!(await this.#retryWait(safeDelay, signal))) {
            yield {
              type: "provider_retry",
              phase: "stopped",
              attempt,
              maxAttempts: attempts,
              reason: error instanceof Error ? error.message : String(error),
            };
            throw error;
          }
          continue;
        }

        if (retryCount > 0) {
          yield {
            type: "provider_retry",
            phase: "stopped",
            attempt,
            maxAttempts: attempts,
            reason: error instanceof Error ? error.message : String(error),
          };
        }

        const currentModel = current.model;
        const policy = this.#fallbackPolicy;
        let fallbackEnabled = false;
        try {
          fallbackEnabled = policy?.enabled() === true;
        } catch {
          // A policy failure must not hide the classified provider error.
        }
        if (!fallbackEnabled
          || !fallbackState
          || !currentModel
          || cancelled(signal)
          || fallbackState.hops >= MAX_MODEL_FALLBACK_HOPS
          || Date.now() - fallbackState.startedAt > MODEL_FALLBACK_WALL_CLOCK_MS) {
          throw error;
        }
        let candidates: readonly ModelFallbackCandidate[];
        try {
          candidates = await policy!.candidates({
            request: current,
            currentModel,
            triedModels: [...fallbackState.triedModels],
          });
        } catch {
          throw error;
        }
        if (cancelled(signal)
          || Date.now() - fallbackState.startedAt > MODEL_FALLBACK_WALL_CLOCK_MS) {
          throw error;
        }
        const candidate = candidates.find((item) =>
          item.model !== currentModel && !fallbackState.triedModels.has(item.model),
        );
        if (!candidate || cancelled(signal)) throw error;

        fallbackState.triedModels.add(candidate.model);
        fallbackState.hops += 1;
        current = { ...current, model: candidate.model };
        yield {
          type: "model_fallback",
          fromModel: currentModel,
          toModel: candidate.model,
          provider: candidate.provider,
          reason: kind as ProviderErrorKind,
        };
        attempt = 0;
      }
    }
  }

  #fallbackState(runId: string, initialModel: string | undefined): {
    readonly startedAt: number;
    readonly triedModels: Set<string>;
    hops: number;
  } {
    let state = this.#fallbackRuns.get(runId);
    if (!state) {
      state = {
        startedAt: Date.now(),
        triedModels: new Set(initialModel === undefined ? [] : [initialModel]),
        hops: 0,
      };
      this.#fallbackRuns.set(runId, state);
      while (this.#fallbackRuns.size > MAX_FALLBACK_RUNS) {
        const oldest = this.#fallbackRuns.keys().next().value;
        if (oldest === undefined) break;
        this.#fallbackRuns.delete(oldest);
      }
    } else if (initialModel !== undefined) {
      state.triedModels.add(initialModel);
    }
    return state;
  }
}
