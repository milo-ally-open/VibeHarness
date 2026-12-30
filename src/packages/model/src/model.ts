import type { ServiceToken } from "@vibeharness/system";
import { createServiceToken } from "@vibeharness/system";

export type MessageRole = "system" | "developer" | "user" | "assistant" | "tool";

export interface ModelToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
}

/** Provider-neutral image data carried between tools, conversations, and model adapters. */
export interface ImageAttachment {
  readonly mimeType: string;
  /** Base64 without a data-URI prefix. */
  readonly data: string;
  /** Optional display caption for a tool-produced image. */
  readonly label?: string;
}

export interface ConversationMessage {
  readonly role: MessageRole;
  readonly content: string;
  /** Persisted conversation chronology for history views; provider adapters must omit it. */
  readonly createdAt?: string;
  /** Provider-supplied reasoning or summary for display; adapters must not send it as user text. */
  readonly reasoning?: string;
  readonly images?: readonly ImageAttachment[];
  readonly name?: string;
  readonly toolCallId?: string;
  readonly toolCalls?: readonly ModelToolCall[];
  readonly isError?: boolean;
  /**
   * Opaque adapter-owned data (cache markers, provider-specific reasoning handles).
   * The kernel never reads, merges, or renders it; it only carries it along so an adapter
   * can round-trip what it produced on an earlier turn.
   */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ModelInfo {
  readonly id: string;
  readonly displayName: string;
  readonly provider: string;
  /** Context window in tokens. Adapters that cannot know it omit it and the kernel skips window-based trimming. */
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly supportsTools?: boolean;
  readonly vision?: boolean;
  readonly reasoning?: boolean;
  /** Provider-advertised reasoning levels for this model. Omit when the provider does not expose them. */
  readonly reasoningEfforts?: readonly ReasoningEffortOption[];
  /** Provider-recommended default reasoning level, when advertised. */
  readonly recommendedReasoningEffort?: string;
}

/** A reasoning level advertised for one specific provider model. */
export interface ReasoningEffortOption {
  readonly value: string;
  readonly label?: string | undefined;
}

export interface ModelToolSpec {
  readonly name: string;
  readonly description: string;
  readonly jsonSchema: Readonly<Record<string, unknown>>;
}

export interface ModelRequest {
  readonly model?: string;
  readonly instructions?: string;
  /** Maximum generated tokens for this request, when the provider supports it. */
  readonly maxOutputTokens?: number;
  readonly messages: readonly ConversationMessage[];
  readonly tools?: readonly ModelToolSpec[];
  /**
   * Opaque caller/adapter data. The kernel never interprets it: the request is passed to
   * `ModelProvider.generate` as-is, so adapters can carry transport options that the kernel
   * intentionally does not model.
   */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ModelRequestOptions {
  readonly signal?: AbortSignal;
}

/** Provider-native context compaction output, already formatted for that provider. */
export interface ModelCompactionResult {
  readonly messages: readonly ConversationMessage[];
  readonly usage?: Usage;
}

/** The selected provider does not expose native compaction for this request. */
export class CompactionUnavailableError extends Error {
  constructor(message = "Provider-native compaction is unavailable.") {
    super(message);
    this.name = "CompactionUnavailableError";
  }
}

/**
 * Provider usage normalized into disjoint prompt buckets. `inputTokens` excludes cached reads
 * and writes; add the optional cache fields to get total prompt tokens. Cache fields stay absent
 * when a provider does not report them.
 */
export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "stop_sequence" | "refusal" | "error";

export type ProviderErrorKind =
  | "aborted"
  | "timeout"
  | "rate_limit"
  | "quota"
  | "server"
  | "auth"
  | "invalid_request"
  | "overflow"
  | "network"
  | "unknown";

export type ModelEvent =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "reasoning_delta"; readonly text: string }
  | {
      /** Incremental arguments; these fragments alone are never executable tool input. */
      readonly type: "tool_call_delta";
      readonly id: string;
      readonly name: string;
      readonly argumentsDelta: string;
    }
  | {
      /** Complete JSON snapshot for speculative safe-tool dispatch; `tool_call` remains authoritative. */
      readonly type: "tool_call_ready";
      readonly id: string;
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    }
  | { readonly type: "tool_call"; readonly id: string; readonly name: string; readonly arguments: unknown }
  | ({ readonly type: "usage" } & Usage)
  | {
      readonly type: "model_fallback";
      readonly fromModel: string;
      readonly toModel: string;
      readonly provider: string;
      readonly reason: ProviderErrorKind;
    }
  | {
      /** Runtime retry lifecycle; it does not represent provider-generated content. */
      readonly type: "provider_retry";
      readonly phase: "started" | "recovered" | "stopped";
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly delayMs?: number;
      readonly reason?: string;
    }
  | {
      /** Overflow recovery compaction started inside MeteredModelProvider. */
      readonly type: "compaction_started";
      readonly compactionId: string;
      readonly providerId?: string;
      readonly model?: string;
    }
  | {
      /** Overflow recovery compaction finished inside MeteredModelProvider. */
      readonly type: "compaction_completed";
      readonly compactionId: string;
      readonly status: "completed" | "failed" | "interrupted";
      readonly mode?: "provider" | "summary";
      readonly providerId?: string;
      readonly model?: string;
      readonly messages?: readonly ConversationMessage[];
      readonly error?: string;
    }
  | {
      readonly type: "done";
      readonly stopReason?: StopReason;
      /** Opaque provider output retained on the assistant message for future protocol round-trips. */
      readonly metadata?: Readonly<Record<string, unknown>>;
    }
  | { readonly type: "error"; readonly error: Error; readonly kind?: ProviderErrorKind };

export interface ModelProvider {
  readonly id: string;
  listModels(): Promise<readonly ModelInfo[]>;
  resolveModel(modelId: string): Promise<ModelInfo>;
  generate(request: ModelRequest, options?: ModelRequestOptions): AsyncIterable<ModelEvent>;
  compact?(request: ModelRequest, options?: ModelRequestOptions): Promise<ModelCompactionResult>;
  /**
   * Stable non-secret identity for replaying provider-owned compaction metadata.
   * Adapters should include every source attribute that makes opaque state endpoint-bound.
   */
  getCompactionReplayIdentity?(modelId?: string): string | undefined | Promise<string | undefined>;
}

export const ModelProviderToken: ServiceToken<ModelProvider> = createServiceToken("model.provider");

/**
 * Retry ladder for transient provider failures (`timeout`, `rate_limit`, `network`).
 * Permanent kinds (`auth`, `quota`, `invalid_request`, `overflow`) are never retried by the kernel, and
 * by default neither are `aborted` (the caller cancelled) or `unknown` (unclassified).
 */
export interface ProviderRetryPolicy {
  /** Total provider calls, including the first attempt. `1` disables retrying. */
  readonly attempts: number;
  /**
   * Delay before each retry in milliseconds: index 0 precedes retry 1, and the last entry
   * repeats when `attempts` outgrows the list. An empty list means retry immediately.
   */
  readonly delaysMs: readonly number[];
  /** Failure kinds allowed to retry the same provider; omitted means all generic retryable kinds. */
  readonly kinds?: readonly ProviderErrorKind[];
}

/**
 * Host-supplied policy read by a runtime around `ModelProvider.generate`. It stays
 * protocol-neutral: it says *whether* to retry or compact, never how a wire format looks.
 * `retry` is applied by the runtime's metered provider wrapper, which re-calls the provider for
 * transient failures while no output has been streamed yet.
 * `overflow` is advisory for hosts and policies: this package never acts on it, and a given
 * runtime may leave `"compact"` unimplemented. `"error"` (the default when omitted) surfaces the
 * classified provider error unchanged; `"compact"` means a runtime that supports compaction
 * should summarize the conversation instead of failing the run.
 */
export interface ProviderPolicy {
  readonly retry?: ProviderRetryPolicy;
  readonly overflow?: "error" | "compact";
}

export const ProviderPolicyToken: ServiceToken<ProviderPolicy> = createServiceToken("model.provider-policy");

export interface ModelFallbackCandidate {
  readonly model: string;
  readonly provider: string;
}

/** Host-owned fallback order. The runtime controls eligibility, hop count, and time budget. */
export interface ModelFallbackPolicy {
  enabled(): boolean;
  /** Hosts may expose a persisted runtime control without rebuilding the provider router. */
  setEnabled?(enabled: boolean): void;
  candidates(input: {
    readonly request: ModelRequest;
    readonly currentModel: string;
    readonly triedModels: readonly string[];
  }): Promise<readonly ModelFallbackCandidate[]>;
}

export const ModelFallbackPolicyToken: ServiceToken<ModelFallbackPolicy> = createServiceToken(
  "model.fallback-policy",
);

/** Provider failures safe for a runtime to retry before it has streamed output. */
export const RETRYABLE_KINDS: ReadonlySet<ProviderErrorKind> = new Set(["timeout", "rate_limit", "network"]);

const OVERFLOW_PATTERNS = [
  /context length|context window|maximum context|model_context_window_exceeded/i,
  /too many tokens|prompt(?: is)? too long|input(?: is)? too long/i,
  /reduce the length|exceeds the maximum|exceeds.*context/i,
  /maximum prompt length|input token count.*exceed|token limit exceeded/i,
];

/**
 * An adapter-classified provider failure. Adapters throw it; a runtime reads `kind` (usually via
 * `classifyProviderError`) to decide whether to retry. A failure that is not retried surfaces
 * unchanged.
 */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  override readonly cause?: unknown;

  constructor(kind: ProviderErrorKind, message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    if (options.status !== undefined) this.status = options.status;
    if (options.cause !== undefined) this.cause = options.cause;
  }

  get retryable(): boolean {
    return RETRYABLE_KINDS.has(this.kind);
  }
}

/** Message-level overflow detection, so an adapter does not have to classify before throwing. */
export function isContextOverflowError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return OVERFLOW_PATTERNS.some((pattern) => pattern.test(message));
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  const status = record.status ?? record.statusCode ?? record.response?.status;
  return typeof status === "number" ? status : undefined;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "AbortError") ||
    (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ABORT_ERR")
  );
}

/**
 * Best-effort classification for adapters that just throw whatever their HTTP layer produced.
 * Overflow wins over status codes: a 400 caused by context length is a compaction problem.
 */
export function classifyProviderError(error: unknown): ProviderErrorKind {
  if (error instanceof ProviderError) return error.kind;
  if (isAbortError(error)) return "aborted";
  if (isContextOverflowError(error)) return "overflow";
  const status = statusOf(error);
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 408) return "timeout";
  if (status !== undefined && status >= 500) return "server";
  if (status !== undefined && status >= 400) return "invalid_request";
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) return "timeout";
  if (/ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|network|socket|terminated/i.test(message)) return "network";
  return "unknown";
}
