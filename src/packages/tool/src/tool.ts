import type { ZodType } from "zod";
import type { ServiceToken } from "@vibeharness/system";
import { createServiceToken } from "@vibeharness/system";
import type { ImageAttachment } from "@vibeharness/model";

export interface ToolDefinition<Args = unknown> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ZodType<Args>;
  /** Provider-ready schema for tools whose authoritative contract is defined externally. */
  readonly inputJsonSchema?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly permissions?: readonly string[];
  readonly surface?: ToolSurface;
  readonly taskWorkspace?: boolean;
  /**
   * Declares that execution never mutates host state. It is a declaration the kernel trusts,
   * not something the kernel verifies: a tool that writes must leave it undefined.
   */
  readonly readOnly?: boolean;
  /**
   * Declares that concurrent executions do not interfere. The kernel only batches calls into
   * one parallel wave when `readOnly` and `parallelSafe` are both true; omission means serial.
   */
  readonly parallelSafe?: boolean;
  /**
   * Per-call output cap in UTF-8 bytes. The kernel never enforces this cap: whatever executes
   * the tool (the host, the SDK default catalog, or execution middleware) must apply it.
   * Omitted means no limit is requested.
   */
  readonly maxOutputBytes?: number;
}

export interface ToolResult {
  readonly content: string;
  readonly images?: readonly ImageAttachment[];
  readonly isError?: boolean;
  /** Workspace changes made by this call, attributed to its model call id by the loop. */
  readonly fileChanges?: readonly ToolFileChange[];
  /** Optional provider-reported token usage for metered tool side requests. */
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
  };
  /** Optional provider request count for metered side calls billed per request. */
  readonly billing?: {
    readonly requests?: number;
  };
}

export interface ToolFileChange {
  readonly path: string;
  readonly operation: "write_file" | "edit_file" | "delete_file" | "move_file";
  readonly added?: number;
  readonly removed?: number;
}

export interface ToolExecutionContext {
  readonly runId: string;
  readonly sessionId: string;
  /** Model call identity for durable tool and child-run attribution. */
  readonly toolCallId?: string;
  /** Selected opaque model id for provider-aware tools; the kernel does not interpret it. */
  readonly model?: string;
  /** Parent run's effective reasoning effort, forwarded to delegated child Agents. */
  readonly reasoningEffort?: string;
  readonly signal?: AbortSignal;
}

export interface ToolProgramDescription {
  readonly toolId: string;
  readonly version: string;
  readonly capabilities: readonly string[];
  readonly constraints: readonly string[];
}

export interface ToolProgramCandidate<State = unknown> {
  readonly toolId: string;
  readonly baseVersion: string;
  readonly candidateVersion: string;
  /** Tool-owned structured state. Must never contain source paths or source text. */
  readonly state: State;
}

export interface ToolProgram<State = unknown, Change = unknown> {
  describe(): ToolProgramDescription;
  inspect(): State;
  propose(change: Change): Promise<ToolProgramCandidate<State>> | ToolProgramCandidate<State>;
  validate(candidate: ToolProgramCandidate<State>): Promise<{ readonly valid: boolean; readonly issues: readonly string[] }> | { readonly valid: boolean; readonly issues: readonly string[] };
}

export interface Tool<Args = unknown> {
  readonly id: string;
  readonly definition: ToolDefinition<Args>;
  readonly program: ToolProgram;
  /** @internal System commit hook; never exposed as a model tool argument. */
  readonly commitCandidate?: (candidate: ToolProgramCandidate) => Promise<void> | void;
  execute(args: Args, context: ToolExecutionContext): Promise<ToolResult>;
}

export type ToolSurface = "task" | "meta";

/**
 * One execution attempt as seen by middleware: the tool name, its validated arguments,
 * the kernel-owned context, and the surface the call was routed through.
 */
export interface ToolCallContext {
  readonly tool: string;
  readonly arguments: unknown;
  readonly context: ToolExecutionContext;
  readonly surface: ToolSurface;
}

/** A plugin-owned pre-execution hook. It may rewrite validated arguments or block the call. */
export type BeforeToolCallHook = (
  call: ToolCallContext,
) => Promise<BeforeToolCallResult | void> | BeforeToolCallResult | void;

export interface BeforeToolCallResult {
  readonly arguments?: unknown;
  readonly block?: boolean;
  readonly reason?: string;
}

export interface BeforeToolCallHookRegistry {
  register(
    hook: BeforeToolCallHook,
    owner?: ToolRegistrationOwner,
  ): { dispose(): void };
  list(): readonly BeforeToolCallHook[];
}

/**
 * Wraps a single execution. `next()` continues the chain and always resolves to a result,
 * so middleware may inspect, replace, short-circuit, or observe without touching the tool.
 */
export type ToolExecutionMiddleware = (call: ToolCallContext, next: () => Promise<ToolResult>) => Promise<ToolResult>;

export interface ToolExecutionMiddlewareRegistry {
  register(
    middleware: ToolExecutionMiddleware,
    owner?: ToolRegistrationOwner,
  ): { dispose(): void };
  list(): readonly ToolExecutionMiddleware[];
}

/**
 * Three-state verdict. A runtime that supports approval reads `ToolApprovalPolicyToken` and
 * awaits `decide()` before executing a tool, then forwards the verdict; resolving `ask`
 * (interactive prompt, timeout, deny fallback) is the host's job, because only the host owns
 * the interactive approval channel.
 */
export type ToolApprovalDecision = "allow" | "deny" | "ask";

/** Everything an approval policy may inspect. Arguments are already schema-validated here. */
export interface ToolApprovalRequest {
  readonly tool: string;
  readonly arguments: unknown;
  readonly context: ToolExecutionContext;
}

/**
 * Host-supplied gate for sensitive tools. A runtime that supports approval reads
 * `ToolApprovalPolicyToken` and calls `decide()` before executing a tool; the shipped
 * `AgentRuntime` does this via its surface-scoped catalogs. Verdicts are never cached, and
 * persistence or "remember this choice" rules stay on the host side.
 */
export interface ToolApprovalPolicy {
  decide(request: ToolApprovalRequest): ToolApprovalDecision | Promise<ToolApprovalDecision>;
}

export interface ToolCatalog {
  register<Args>(tool: Tool<Args>, owner?: ToolRegistrationOwner): { dispose(): void };
  list(surface?: ToolSurface): readonly Tool<unknown>[];
  replace<Args>(name: string, candidate: Tool<Args>, owner?: ToolRegistrationOwner): Promise<void>;
  execute(name: string, args: unknown, context: ToolExecutionContext, surface?: ToolSurface): Promise<ToolResult>;
  observations(limit?: number): readonly ToolObservation[];
}

export interface ToolObservation {
  readonly toolId: string;
  readonly runId: string;
  readonly succeeded: boolean;
  readonly summary: string;
  readonly at: Date;
}

export interface ToolRegistrationOwner {
  readonly pluginName: string;
  readonly instanceId: string;
  readonly isActive: () => boolean;
}

export const ToolCatalogToken: ServiceToken<ToolCatalog> = createServiceToken("tool.catalog");
export const ToolExecutionMiddlewareRegistryToken: ServiceToken<ToolExecutionMiddlewareRegistry> =
  createServiceToken("tool.execution-middleware-registry");
export const BeforeToolCallHookRegistryToken: ServiceToken<BeforeToolCallHookRegistry> =
  createServiceToken("tool.before-call-hook-registry");
export const ToolApprovalPolicyToken: ServiceToken<ToolApprovalPolicy> = createServiceToken("tool.approval-policy");
