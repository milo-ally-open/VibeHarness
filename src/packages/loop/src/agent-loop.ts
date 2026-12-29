import type { ServiceToken } from "@vibeharness/system";
import { createServiceToken } from "@vibeharness/system";
import type { ImageAttachment, ModelProvider, Usage } from "@vibeharness/model";
import type { ToolApprovalPolicy, ToolCatalog, ToolFileChange } from "@vibeharness/tool";
import type { CompactionPolicy, ContextManager, SessionStore } from "@vibeharness/context";

export interface AgentInput {
  readonly sessionId: string;
  readonly message: string;
  /** Origin of this input. Hosts use developer for internal workflow continuation, never user-authored text. */
  readonly messageRole?: "user" | "developer";
  readonly images?: readonly ImageAttachment[];
  readonly runId?: string;
  readonly model?: string;
  /** Optional per-run provider reasoning override selected in the desktop composer. */
  readonly reasoningEffort?: string;
  /** Durable session execution mode selected by the host. */
  readonly sessionMode?: "default" | "plan" | "goal" | "learn";
  readonly instructions?: string;
  readonly maxIterations?: number;
  readonly budget?: TurnBudgetLimits;
  readonly signal?: AbortSignal;
}

/** Spending limits for one run. Omitted fields mean "no limit". */
export interface TurnBudgetLimits {
  readonly maxTokens?: number | null;
  readonly maxToolCalls?: number | null;
  readonly deadlineMs?: number | null;
}

export type BudgetReason = "tokens" | "deadline" | "tool_calls";

/** Read-only budget view handed to loops; the runtime owns accounting and enforcement. */
export interface RunBudget {
  readonly limits: TurnBudgetLimits;
  readonly usedTokens: number;
  readonly usedToolCalls: number;
  exhausted(): BudgetReason | undefined;
}

/**
 * What a loop may use for one run.
 *
 * `approval`, `compaction`, and `subagents` follow one precedence rule: a field that is present
 * is authoritative for the run. A runtime that supports this field reads the matching service
 * token (`ToolApprovalPolicyToken`, `CompactionPolicyToken`, `SubagentRunnerToken`) and exposes
 * it here; when the field is absent the capability is unavailable for the run.
 */
export interface AgentCapabilities {
  readonly model: ModelProvider;
  /** User workspace tools; never includes meta tools. */
  readonly tools: ToolCatalog;
  /** Separately authorized meta-cognition/evolution surface. */
  readonly metaTools: ToolCatalog;
  readonly sessions: SessionStore;
  readonly context: ContextManager;
  readonly budget?: RunBudget;
  /** Present when the host wants gated execution; absent means the loop may call every tool. */
  readonly approval?: ToolApprovalPolicy;
  /** Present when overflow may be recovered by summarizing; absent means overflow ends the run. */
  readonly compaction?: CompactionPolicy;
  /** Present when the loop may delegate to child agents; absent means delegation is unavailable. */
  readonly subagents?: SubagentRunner;
}

/**
 * One delegation to a child agent. The parent identity travels with the request so the host can
 * attribute usage, enforce depth and budget, and keep the child's transcript addressable.
 */
export interface SubagentRequest {
  readonly parentRunId: string;
  /** Tool call that delegated this child, when the loop can provide one. */
  readonly parentCallId?: string;
  /** Session the child runs in; a host may reuse the parent session or fork a child session. */
  readonly sessionId: string;
  readonly task: string;
  /** Parent turn's selected opaque model id, when one was explicitly selected. */
  readonly model?: string;
  /** Parent turn's reasoning effort, when explicitly selected. */
  readonly reasoningEffort?: string;
  /** Start independently of the parent turn and return an address for later `wait`. */
  readonly background?: boolean;
  /** Host-assigned child identity used when the runner starts work asynchronously. */
  readonly childSessionId?: string;
  /** 0 for a direct child of the top-level run; the host decides how deep delegation may go. */
  readonly depth: number;
  /** Per-child model/tool loop iterations; zero means unlimited. */
  readonly maxIterations?: number;
  readonly budget?: TurnBudgetLimits;
}

/** What the parent gets back: a text summary plus optional accounting, never the child transcript. */
export interface SubagentResult {
  readonly summary: string;
  readonly status?: "running" | "completed" | "failed" | "aborted" | "interrupted";
  readonly usage?: Usage;
  readonly sessionId?: string;
  readonly runId?: string;
  readonly toolCalls?: number;
}

/**
 * Host-implemented child runner. The kernel only describes the call; it does not spawn agents,
 * share the parent's budget automatically, or guess a result when the child fails.
 */
export interface SubagentRunner {
  run(request: SubagentRequest, options?: { readonly signal?: AbortSignal }): Promise<SubagentResult>;
  /** True only while the host retains this child session's role-scoped execution context. */
  isChildSession?(sessionId: string): boolean;
  /** Wait for a background child; timeout returns its current running state. */
  waitFor?(
    sessionId: string,
    options: {
      readonly parentSessionId: string;
      readonly timeoutMs?: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<SubagentResult>;
  /** Continue a known child session with the same role-scoped policy used for its first turn. */
  continueSession?(
    sessionId: string,
    message: string,
    options?: {
      readonly runId?: string;
      readonly signal?: AbortSignal;
      readonly model?: string;
      readonly reasoningEffort?: string;
      readonly sessionMode?: "default" | "plan" | "goal" | "learn";
    },
  ): Promise<SubagentResult>;
  /** Fork a child session inheriting a balanced prefix of the parent's conversation transcript. */
  forkChildSession?(options: {
    readonly parentSessionId: string;
    readonly roleId?: string;
    readonly roleName?: string;
    readonly task?: string;
    readonly instructions?: string;
  }): Promise<{ readonly sessionId: string }>;
  /** Parent session for a known child, used to inherit the active host permission policy. */
  parentSessionId?(sessionId: string): string | undefined;
}

export type AgentEventPayload =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "reasoning_delta"; readonly text: string }
  | {
      /** Live, explicitly estimated token usage for the model request currently streaming. */
      readonly type: "usage_estimate";
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly contextWindow?: number;
      readonly breakdown: {
        readonly system: number;
        readonly tools: number;
        readonly skills: number;
        readonly messages: number;
        readonly other: number;
      };
      readonly skillCount: number;
      readonly model: string;
    }
  /** A queued user instruction has been appended to the session and will steer the next model request. */
  | { readonly type: "steer_delivered"; readonly queueId?: string; readonly text: string }
  | {
      /** Ephemeral model-side progress; the Agent does not write it to session history. */
      readonly type: "tool_call_progress";
      readonly count: number;
      readonly tool?: string;
      readonly names?: readonly string[];
      readonly path?: string;
      readonly chars: number;
    }
  | {
      readonly type: "tool_start";
      readonly tool: string;
      readonly callId: string;
      /** Parsed model arguments, included for structured live tool rendering. */
      readonly input?: unknown;
    }
  | {
      readonly type: "tool_result";
      readonly tool: string;
      readonly callId: string;
      /** Parsed model arguments, included so hosts can render the completed action. */
      readonly input?: unknown;
      readonly result: string;
      readonly images?: readonly ImageAttachment[];
      readonly isError?: boolean;
    }
  | {
      /** Durable plan state changed after a successful update_plan tool call. */
      readonly type: "plan_updated";
      readonly sessionId: string;
      readonly callId: string;
      readonly steps: readonly {
        readonly title: string;
        readonly status: "pending" | "in_progress" | "completed" | "cancelled";
      }[];
      readonly explanation?: string;
    }
  | {
      /** A plan-mode writer successfully saved a plan document under plans/. */
      readonly type: "plan_documented";
      readonly sessionId: string;
      readonly path: string;
    }
  | ({ readonly type: "file_changed"; readonly callId: string } & ToolFileChange)
  | { readonly type: "iteration"; readonly index: number }
  | ({ readonly type: "usage" } & Usage)
  | {
      readonly type: "model_fallback";
      readonly fromModel: string;
      readonly toModel: string;
      readonly provider: string;
      readonly reason: string;
    }
  | {
      /** Runtime retry lifecycle; shown to the host while the model stream is recovering. */
      readonly type: "provider_retry";
      readonly phase: "started" | "recovered" | "stopped";
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly delayMs?: number;
      readonly reason?: string;
    }
  | {
      /** Context compaction started (preflight or overflow recovery). */
      readonly type: "compaction_started";
      readonly compactionId: string;
      readonly phase: "preflight" | "overflow";
      readonly providerId?: string;
      readonly model?: string;
    }
  | {
      /** Context compaction completed (preflight or overflow recovery). */
      readonly type: "compaction_completed";
      readonly compactionId: string;
      readonly phase: "preflight" | "overflow";
      readonly status: "completed" | "failed" | "interrupted";
      readonly mode?: "provider" | "summary";
      readonly providerId?: string;
      readonly model?: string;
      readonly error?: string;
    }
  | { readonly type: "budget_exhausted"; readonly reason: BudgetReason; readonly used: number; readonly limit: number }
  | { readonly type: "done"; readonly runId: string }
  | { readonly type: "error"; readonly error: Error };

/** Kernel-assigned identity and ordering. Loops emit payloads; the runtime stamps the envelope. */
export interface AgentEventEnvelope {
  readonly runId: string;
  readonly seq: number;
  readonly ts: number;
}

export type AgentEvent = AgentEventPayload & AgentEventEnvelope;

export interface AgentLoop {
  readonly id: string;
  run(input: AgentInput, runtime: AgentCapabilities): AsyncIterable<AgentEventPayload>;
  cancel(runId: string): Promise<void>;
  dispose(): Promise<void>;
}

export const AgentLoopToken: ServiceToken<AgentLoop> = createServiceToken("agent.loop");
export const SubagentRunnerToken: ServiceToken<SubagentRunner> = createServiceToken("agent.subagent-runner");
