import {
  createPluginRuntime as createSystemRuntime,
  createPluginRuntimeFromManifest as createSystemRuntimeFromManifest,
  PluginRuntime,
  BudgetExceededError,
  SessionBusyError,
  type PluginEntry,
  type PluginManifest,
  type PluginManifestEntry,
  type RuntimeOptions,
  type ReloadResult,
  type PluginReplacementTransaction,
} from "@vibeharness/system";
import type { PluginDefinition, PluginFiber, ReloadablePluginRuntime, ServiceToken } from "@vibeharness/system";
import { AgentLoopToken, SubagentRunnerToken, type AgentCapabilities, type AgentEvent, type AgentEventPayload, type AgentInput, type AgentLoop } from "@vibeharness/loop";
import {
  ModelFallbackPolicyToken,
  ModelProviderToken,
  ProviderPolicyToken,
  type Usage,
} from "@vibeharness/model";
import { MeteredModelProvider, RunBudget, UsageMeter } from "./budget.js";
import { CompactingContextManager, PolicyOverflowCompactor } from "./policies.js";
import { CompactionPolicyToken, ContextManagerToken, SessionStoreToken } from "@vibeharness/context";
import {
  BeforeToolCallHookRegistryToken,
  ToolApprovalPolicyToken,
  ToolCatalogToken,
  ToolExecutionMiddlewareRegistryToken,
  type Tool,
  type BeforeToolCallHookRegistry,
  type ToolApprovalPolicy,
  type ToolCatalog,
  type ToolExecutionContext,
  type ToolExecutionMiddlewareRegistry,
  type ToolObservation,
  type ToolResult,
  type ToolSurface,
} from "@vibeharness/tool";

export type { PluginEntry, PluginManifest, PluginManifestEntry, ReloadResult, PluginReplacementTransaction, RuntimeOptions };

export type AgentRunEndEvent = {
  readonly runId: string;
  readonly sessionId: string;
  readonly status: "completed" | "aborted" | "error" | "interrupted";
  readonly error?: string;
};

export type AgentRunEndHook = (event: AgentRunEndEvent) => void | Promise<void>;

export type AgentRunStartEvent = {
  readonly runId: string;
  readonly sessionId: string;
  readonly text: string;
};

export type AgentRunStartHook = (event: AgentRunStartEvent) => void | Promise<void>;

/** How many finished runs keep their event log for `eventsSince()`. */
const MAX_TRACKED_RUNS = 16;
/** Events retained per run; older events fall out of the replay window first. */
const MAX_EVENTS_PER_RUN = 1024;

interface RunRecord {
  readonly events: AgentEvent[];
  readonly meter: UsageMeter;
}

/**
 * Read-only catalog view locked to a single tool surface. The task and meta surfaces are
 * separate authorities: neither can discover or execute the other's tools, whatever the
 * underlying catalog does. Mutations stay on {@link ToolCatalogToken}.
 *
 * When an approval policy is supplied, every call is gated after the tool's schema accepted the
 * arguments and before the budget is charged or the tool runs: `deny` and `ask` end as error
 * results, so an unresolved verdict can never reach execution.
 */
export class SurfaceScopedToolCatalog implements ToolCatalog {
  readonly #inner: ToolCatalog;
  readonly #surface: ToolSurface;
  readonly #onExecute: (() => void) | undefined;
  readonly #approval: ToolApprovalPolicy | undefined;
  readonly #onUsage: ((usage: Usage) => void) | undefined;
  readonly #middlewares: ToolExecutionMiddlewareRegistry | undefined;
  readonly #beforeCallHooks: BeforeToolCallHookRegistry | undefined;

  constructor(
    inner: ToolCatalog,
    surface: ToolSurface,
    onExecute?: () => void,
    approval?: ToolApprovalPolicy,
    onUsage?: (usage: Usage) => void,
    middlewares?: ToolExecutionMiddlewareRegistry,
    beforeCallHooks?: BeforeToolCallHookRegistry,
  ) {
    this.#inner = inner;
    this.#surface = surface;
    this.#onExecute = onExecute;
    this.#approval = approval;
    this.#onUsage = onUsage;
    this.#middlewares = middlewares;
    this.#beforeCallHooks = beforeCallHooks;
  }

  get surface(): ToolSurface {
    return this.#surface;
  }

  register<Args>(_tool: Tool<Args>): never {
    throw new TypeError("A surface-scoped catalog is read-only; register tools through ToolCatalogToken.");
  }

  async replace<Args>(): Promise<never> {
    throw new TypeError("A surface-scoped catalog is read-only; replace tools through ToolCatalogToken.");
  }

  list(surface: ToolSurface = this.#surface): readonly Tool<unknown>[] {
    this.#assertSurface(surface);
    return this.#inner.list(this.#surface);
  }

  async execute(name: string, args: unknown, context: ToolExecutionContext, surface: ToolSurface = this.#surface): Promise<ToolResult> {
    this.#assertSurface(surface);
    const tool = this.list().find((entry) => entry.definition.name === name);
    if (tool === undefined) {
      return { content: `Tool '${name}' is not available on the ${this.#surface} surface.`, isError: true };
    }
    // The approval contract promises validated arguments, and a policy must judge what will run,
    // so the schema decides first: malformed calls neither prompt the host nor spend budget.
    const parsed = tool.definition.inputSchema.safeParse(args);
    if (!parsed.success) {
      return { content: `Invalid arguments for '${name}': ${parsed.error.message}`, isError: true };
    }
    let validatedArguments: unknown = parsed.data;
    const hookContext = {
      tool: name,
      arguments: validatedArguments,
      context,
      surface: this.#surface,
    } as const;
    for (const hook of this.#beforeCallHooks?.list() ?? []) {
      try {
        const outcome = await hook({ ...hookContext, arguments: validatedArguments });
        if (outcome?.block) {
          return {
            content: outcome.reason ?? `Tool '${name}' was blocked by a before-call hook.`,
            isError: true,
          };
        }
        if (outcome?.arguments !== undefined) {
          const rewritten = tool.definition.inputSchema.safeParse(outcome.arguments);
          if (!rewritten.success) {
            return {
              content: [
                `A before-call hook provided invalid arguments for '${name}': `,
                rewritten.error.message,
              ].join(""),
              isError: true,
            };
          }
          validatedArguments = rewritten.data;
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return {
          content: [
            `Tool '${name}' was blocked because a before-call hook failed: `,
            reason,
          ].join(""),
          isError: true,
        };
      }
    }
    const decision = await this.#approval?.decide({
      tool: name,
      arguments: validatedArguments,
      context,
    });
    if (decision === "deny") {
      return { content: `Tool '${name}' was denied by the approval policy.`, isError: true };
    }
    if (decision === "ask") {
      return { content: `Tool '${name}' requires host approval before it can run.`, isError: true };
    }
    this.#onExecute?.();
    // The inner catalog validates again; passing the raw arguments keeps that validation authoritative.
    const toolContext = {
      tool: name,
      arguments: validatedArguments,
      context,
      surface: this.#surface,
    } as const;
    let execute = () => this.#inner.execute(name, validatedArguments, context, this.#surface);
    for (const middleware of [...(this.#middlewares?.list() ?? [])].reverse()) {
      const next = execute;
      execute = () => middleware(toolContext, next);
    }
    let result: ToolResult;
    try {
      result = await execute();
    } catch (error) {
      result = {
        content: error instanceof Error ? error.message : String(error),
        isError: true,
      };
    }
    if (result.usage) this.#onUsage?.(result.usage);
    return result;
  }

  observations(limit?: number): readonly ToolObservation[] {
    const ids = new Set(this.list().map((tool) => tool.id));
    const scoped = this.#inner.observations().filter((observation) => ids.has(observation.toolId));
    return limit === undefined ? scoped : scoped.slice(0, limit);
  }

  #assertSurface(surface: ToolSurface): void {
    if (surface !== this.#surface) {
      throw new TypeError(`The ${this.#surface} surface cannot access '${surface}' tools.`);
    }
  }
}

export class AgentRuntime implements ReloadablePluginRuntime {
  readonly #runs = new Map<string, RunRecord>();
  readonly #locks = new Map<string, string>();
  readonly #runStartHooks = new Set<AgentRunStartHook>();
  readonly #runEndHooks = new Set<AgentRunEndHook>();

  constructor(readonly plugins: PluginRuntime) {}

  get kernel() {
    return this.plugins.kernel;
  }

  get<T>(token: ServiceToken<T>): T {
    return this.plugins.get(token);
  }

  has<T>(token: ServiceToken<T>): boolean {
    return this.plugins.has(token);
  }

  /** Register a host lifecycle observer. Disposing the registration removes the observer. */
  onRunEnd(hook: AgentRunEndHook): { dispose(): void } {
    this.#runEndHooks.add(hook);
    return { dispose: () => this.#runEndHooks.delete(hook) };
  }

  /** Register a host lifecycle observer for the start of each user turn. */
  onRunStart(hook: AgentRunStartHook): { dispose(): void } {
    this.#runStartHooks.add(hook);
    return { dispose: () => this.#runStartHooks.delete(hook) };
  }

  /**
   * Starts a run with every registered policy wired in. Approval gates tool calls, compaction
   * trims the prepared context and recovers a provider overflow, the run budget meters usage, and
   * the provider policy drives retries. A policy missing from the registry stays missing from
   * {@link AgentCapabilities}, so a host opts in per capability rather than per runtime.
   */
  run(input: AgentInput): AsyncIterable<AgentEvent> {
    const loop = this.get(AgentLoopToken);
    const catalog = this.get(ToolCatalogToken);
    const sessions = this.get(SessionStoreToken);
    const meter = new UsageMeter();
    const budget = input.budget === undefined ? undefined : new RunBudget(input.budget, meter);
    const providerPolicy = this.has(ProviderPolicyToken) ? this.get(ProviderPolicyToken) : undefined;
    const fallbackPolicy = this.has(ModelFallbackPolicyToken)
      ? this.get(ModelFallbackPolicyToken)
      : undefined;
    const approval = this.has(ToolApprovalPolicyToken) ? this.get(ToolApprovalPolicyToken) : undefined;
    const middlewares = this.has(ToolExecutionMiddlewareRegistryToken)
      ? this.get(ToolExecutionMiddlewareRegistryToken)
      : undefined;
    const beforeCallHooks = this.has(BeforeToolCallHookRegistryToken)
      ? this.get(BeforeToolCallHookRegistryToken)
      : undefined;
    const compaction = this.has(CompactionPolicyToken) ? this.get(CompactionPolicyToken) : undefined;
    const subagents = this.has(SubagentRunnerToken) ? this.get(SubagentRunnerToken) : undefined;
    // `ProviderPolicy.overflow: "compact"` is only actionable with a registered compaction policy.
    // Without one the compactor stays undefined and the classified overflow error surfaces as-is.
    let model: MeteredModelProvider;
    const overflow = compaction === undefined
      ? undefined
      : new PolicyOverflowCompactor(compaction, () => sessions.getOrCreate(input.sessionId), () => model);
    model = new MeteredModelProvider(
      this.get(ModelProviderToken),
      meter,
      budget,
      providerPolicy,
      overflow,
      undefined,
      fallbackPolicy,
    );
    const baseContext = this.get(ContextManagerToken);
    const context = compaction === undefined
      ? baseContext
      : new CompactingContextManager(baseContext, compaction, input.signal, model);
    const guard = budget === undefined ? undefined : (): void => {
      const report = budget.describe();
      if (report) throw new BudgetExceededError(report.reason, report.used, report.limit);
      budget.countToolCall();
    };
    const capabilities: AgentCapabilities = {
      model,
      tools: new SurfaceScopedToolCatalog(
        catalog,
        "task",
        guard,
        approval,
        (usage) => meter.add(usage),
        middlewares,
        beforeCallHooks,
      ),
      metaTools: new SurfaceScopedToolCatalog(
        catalog,
        "meta",
        guard,
        approval,
        (usage) => meter.add(usage),
        middlewares,
        beforeCallHooks,
      ),
      sessions,
      context,
      ...(budget === undefined ? {} : { budget }),
      ...(approval === undefined ? {} : { approval }),
      ...(compaction === undefined ? {} : { compaction }),
      ...(subagents === undefined ? {} : { subagents }),
    };
    return this.#stamp(loop, input, capabilities, meter, budget);
  }

  /** Provider-reported usage for a tracked run; zeroes once the replay window forgets it. */
  usage(runId: string): Usage {
    const record = this.#runs.get(runId);
    return record === undefined ? { inputTokens: 0, outputTokens: 0 } : record.meter.snapshot();
  }

  /** Events of a tracked run with `seq` greater than `afterSeq`. */
  eventsSince(runId: string, afterSeq = 0): readonly AgentEvent[] {
    const record = this.#runs.get(runId);
    return record === undefined ? [] : record.events.filter((event) => event.seq > afterSeq);
  }

  /** The run currently holding a session, when any. */
  activeRun(sessionId: string): string | undefined {
    return this.#locks.get(sessionId);
  }

  /**
   * Stamps every loop payload with the kernel-owned envelope and keeps a bounded replay log.
   * The session lock is acquired when iteration starts and released when the stream ends,
   * so an abandoned stream never blocks the session forever.
   */
  async *#stamp(
    loop: AgentLoop,
    input: AgentInput,
    capabilities: AgentCapabilities,
    meter: UsageMeter,
    budget: RunBudget | undefined,
  ): AsyncGenerator<AgentEvent> {
    const runId = input.runId ?? globalThis.crypto.randomUUID();
    const active = this.#locks.get(input.sessionId);
    if (active !== undefined) throw new SessionBusyError(input.sessionId, active);
    this.#locks.set(input.sessionId, runId);
    const record: RunRecord = { events: [], meter };
    this.#runs.set(runId, record);
    while (this.#runs.size > MAX_TRACKED_RUNS) {
      const oldest = this.#runs.keys().next().value;
      if (oldest === undefined) break;
      this.#runs.delete(oldest);
    }
    let seq = 0;
    let ts = 0;
    let status: AgentRunEndEvent["status"] = "interrupted";
    let failure: string | undefined;
    let runEndNotified = false;
    const stamp = (payload: AgentEventPayload): AgentEvent => {
      seq += 1;
      ts = Math.max(ts, Date.now());
      const event = { ...payload, runId, seq, ts } as AgentEvent;
      record.events.push(event);
      if (record.events.length > MAX_EVENTS_PER_RUN) record.events.shift();
      return event;
    };
    const notifyRunEnd = async (): Promise<void> => {
      if (runEndNotified) return;
      runEndNotified = true;
      if (input.signal?.aborted && status !== "completed") {
        status = "aborted";
      }
      const event: AgentRunEndEvent = {
        runId,
        sessionId: input.sessionId,
        status,
        ...(failure === undefined ? {} : { error: failure }),
      };
      for (const hook of [...this.#runEndHooks]) {
        try {
          await hook(event);
        } catch {
          // Lifecycle observers must not prevent the run lock from being released.
        }
      }
    };
    try {
      const startEvent: AgentRunStartEvent = {
        runId,
        sessionId: input.sessionId,
        text: input.message,
      };
      for (const hook of [...this.#runStartHooks]) {
        try {
          await hook(startEvent);
        } catch {
          // Lifecycle observers must not prevent a turn from starting.
        }
      }
      for await (const payload of loop.run(input, capabilities)) {
        if (payload.type === "done") status = "completed";
        else if (payload.type === "error") {
          status = "error";
          failure = payload.error.message;
        }
        if (payload.type === "done" || payload.type === "error") {
          await notifyRunEnd();
        }
        yield stamp(payload);
        const report = budget?.describe();
        if (report) {
          yield stamp({ type: "budget_exhausted", ...report });
          return;
        }
      }
    } catch (error) {
      if (error instanceof BudgetExceededError) {
        yield stamp({ type: "budget_exhausted", reason: error.reason, used: error.used, limit: error.limit });
        return;
      }
      status = input.signal?.aborted ? "aborted" : "error";
      failure = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      await notifyRunEnd();
      this.#locks.delete(input.sessionId);
    }
  }

  getFiber(name: string): PluginFiber | undefined {
    return this.plugins.getFiber(name);
  }

  listPlugins(): ReturnType<PluginRuntime["listPlugins"]> {
    return this.plugins.listPlugins();
  }

  addPlugin<Config>(definition: PluginDefinition<Config>, config?: unknown): Promise<PluginFiber<Config> | undefined> {
    return this.plugins.addPlugin(definition, config);
  }

  setPluginEnabled(name: string, enabled: boolean): Promise<void> {
    return this.plugins.setPluginEnabled(name, enabled);
  }

  updatePluginConfig(name: string, config: unknown): Promise<ReloadResult | undefined> {
    return this.plugins.updatePluginConfig(name, config);
  }

  removePlugin(name: string): Promise<void> {
    return this.plugins.removePlugin(name);
  }

  replacePlugin<Config>(name: string, definition: PluginDefinition<Config>, config?: unknown, options: { readonly quiesceTimeoutMs?: number } = {}): Promise<ReloadResult> {
    return this.plugins.replacePlugin(name, definition, config, options);
  }

  createPluginReplacementTransaction<Config>(name: string, definition: PluginDefinition<Config>, config?: unknown, options: { readonly quiesceTimeoutMs?: number } = {}): PluginReplacementTransaction {
    return this.plugins.createPluginReplacementTransaction(name, definition, config, options);
  }

  async dispose(): Promise<void> {
    this.#locks.clear();
    this.#runs.clear();
    this.#runStartHooks.clear();
    this.#runEndHooks.clear();
    await this.plugins.dispose();
  }
}

export async function createRuntime(options: RuntimeOptions = {}): Promise<AgentRuntime> {
  return new AgentRuntime(await createSystemRuntime(options));
}

export async function createRuntimeFromManifest(
  manifest: PluginManifest,
  registry: ReadonlyMap<string, PluginDefinition<unknown>> | Record<string, PluginDefinition<unknown>>,
): Promise<AgentRuntime> {
  return new AgentRuntime(await createSystemRuntimeFromManifest(manifest, registry));
}

export function getToolCatalog(runtime: AgentRuntime): ToolCatalog {
  return runtime.get(ToolCatalogToken);
}
