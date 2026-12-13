import { definePlugin, EvolutionManagerToken, SystemEvolutionManager, VibeHarnessError } from "@vibeharness/system";
import type { PluginDefinition, SystemEvolutionManager as EvolutionRegistry } from "@vibeharness/system";
import {
  BeforeToolCallHookRegistryToken,
  ToolCatalogToken,
  ToolExecutionMiddlewareRegistryToken,
} from "@vibeharness/tool";
import type { Tool, ToolCatalog, ToolExecutionContext, ToolObservation, ToolRegistrationOwner, ToolResult } from "@vibeharness/tool";
import { createToolExecutionMiddlewareRegistry } from "./toolMiddleware.js";
import { createBeforeToolCallHookRegistry } from "./beforeToolCallHooks.js";

interface Registration {
  readonly tool: Tool<unknown>;
  readonly owner?: ToolRegistrationOwner;
  active: boolean;
}

/**
 * Default catalog: duplicate detection, meta-tool hardening, atomic replacement,
 * per-tool timeouts and a bounded observation log. Replace it when your host needs
 * approvals, persistence, or a different replacement policy.
 */
class DefaultToolCatalog implements ToolCatalog {
  readonly #registrations = new Map<string, Registration[]>();
  readonly #observed: ToolObservation[] = [];
  readonly #evolution: EvolutionRegistry;

  constructor(evolution: EvolutionRegistry) {
    this.#evolution = evolution;
  }

  register<Args>(tool: Tool<Args>, owner?: ToolRegistrationOwner): { dispose(): void } {
    const name = tool.definition.name.trim();
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name)) {
      throw new VibeHarnessError("INVALID_PLUGIN", `Tool name '${name}' is invalid.`);
    }
    const registeredTool: Tool<unknown> = tool.definition.surface === "meta"
      ? {
        id: tool.id,
        definition: tool.definition,
        execute: (args, executionContext) => tool.execute(args as Args, executionContext),
        program: Object.freeze({
          describe: () => ({
            toolId: tool.id,
            version: "1",
            capabilities: [],
            constraints: ["Meta tools cannot be programmed."],
          }),
          inspect: () => ({ programmable: false }),
          propose: () => { throw new Error("Meta tools cannot be programmed."); },
          validate: () => ({ valid: false, issues: ["Meta tools cannot be programmed."] }),
        }),
      }
      : tool as Tool<unknown>;
    const registration: Registration = {
      tool: registeredTool,
      ...(owner === undefined ? {} : { owner }),
      active: true,
    };
    const current = this.#registrations.get(name) ?? [];
    const duplicate = current.find((entry) =>
      this.#isActive(entry) &&
      (!owner || !entry.owner || entry.owner.pluginName !== owner.pluginName)
    );
    if (duplicate) {
      throw new VibeHarnessError(
        "DUPLICATE_SERVICE",
        `Tool '${name}' is already registered by '${duplicate.owner?.pluginName ?? "an unmanaged tool"}'.`,
      );
    }
    current.push(registration);
    this.#registrations.set(name, current);
    const committer = registeredTool.commitCandidate ?? (() => {
      throw new Error(`Tool '${tool.id}' has no candidate commit handler.`);
    });
    const evolutionRegistration = registeredTool.definition.surface === "meta"
      ? { dispose() {} }
      : this.#evolution.register(registeredTool.id, registeredTool.program, committer);
    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        registration.active = false;
        evolutionRegistration.dispose();
        const registrations = this.#registrations.get(name);
        if (!registrations) return;
        const index = registrations.indexOf(registration);
        if (index >= 0) registrations.splice(index, 1);
        if (registrations.length === 0) this.#registrations.delete(name);
      },
    };
  }

  list(surface: "task" | "meta" = "task"): readonly Tool<unknown>[] {
    const result: Tool<unknown>[] = [];
    for (const [name, registrations] of this.#registrations) {
      const active = registrations.filter((entry) => this.#isActive(entry));
      if (active.length > 1) {
        throw new VibeHarnessError(
          "DUPLICATE_SERVICE",
          `More than one active tool is named '${name}'.`,
        );
      }
      if (active[0] && (active[0].tool.definition.surface ?? "task") === surface) result.push(active[0].tool);
    }
    return result;
  }

  async replace<Args>(name: string, candidate: Tool<Args>, owner?: ToolRegistrationOwner): Promise<void> {
    const current = this.#registrations.get(name)?.find((entry) => this.#isActive(entry));
    if (!current) throw new Error(`Tool '${name}' is not active.`);
    if (candidate.definition.name !== name) throw new Error("Candidate tool name must match the active tool.");
    const replacement: Registration = {
      tool: candidate as Tool<unknown>,
      ...(owner === undefined ? {} : { owner }),
      active: true,
    };
    const list = this.#registrations.get(name)!;
    const index = list.indexOf(current);
    list[index] = replacement;
    current.active = false;
    // This pointer swap is the commit point. The previous registration is kept available
    // until the swap succeeds, so a failed candidate leaves the old implementation active.
    if (this.#registrations.get(name)?.find((entry) => this.#isActive(entry))?.tool !== candidate) {
      list[index] = current;
      current.active = true;
      throw new Error(`Atomic replacement of '${name}' failed.`);
    }
  }

  async execute(
    name: string,
    args: unknown,
    context: ToolExecutionContext,
    surface: "task" | "meta" = "task",
  ): Promise<ToolResult> {
    const tool = this.list(surface).find((entry) => entry.definition.name === name);
    if (!tool) return { content: `Tool '${name}' is not registered.`, isError: true };
    const parsed = tool.definition.inputSchema.safeParse(args);
    if (!parsed.success) return { content: `Invalid arguments for '${name}': ${parsed.error.message}`, isError: true };

    const controller = new AbortController();
    const relayAbort = (): void => controller.abort(context.signal?.reason);
    if (context.signal?.aborted) relayAbort();
    else context.signal?.addEventListener("abort", relayAbort, { once: true });
    const timeout = tool.definition.timeoutMs === undefined
      ? undefined
      : setTimeout(
        () => controller.abort(new DOMException(`Tool '${name}' timed out.`, "TimeoutError")),
        tool.definition.timeoutMs,
      );
    try {
      const result = await tool.execute(parsed.data, {
        runId: context.runId,
        sessionId: context.sessionId,
        ...(context.toolCallId === undefined ? {} : { toolCallId: context.toolCallId }),
        ...(context.model === undefined ? {} : { model: context.model }),
        signal: controller.signal,
      });
      this.#record(name, context.runId, result);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result = { content: message, isError: true };
      this.#record(name, context.runId, result);
      return result;
    } finally {
      if (timeout) clearTimeout(timeout);
      context.signal?.removeEventListener("abort", relayAbort);
    }
  }

  observations(limit = 30): readonly ToolObservation[] {
    return this.#observed.slice(-Math.max(0, limit));
  }

  #record(toolId: string, runId: string, result: ToolResult): void {
    this.#observed.push(Object.freeze({
      toolId,
      runId,
      succeeded: !result.isError,
      summary: result.content.slice(0, 500),
      at: new Date(),
    }));
    if (this.#observed.length > 200) this.#observed.splice(0, this.#observed.length - 200);
  }

  #isActive(entry: Registration): boolean {
    return entry.active && (entry.owner?.isActive() ?? true);
  }
}

export interface DefaultToolCatalogOptions {
  readonly name: string;
  readonly version: string;
}

/** Registers a fresh catalog together with the evolution registry it commits programming changes through. */
export function createToolCatalog(options: DefaultToolCatalogOptions): PluginDefinition {
  return definePlugin({
    name: options.name,
    version: options.version,
    provides: [
      ToolCatalogToken,
      EvolutionManagerToken,
      ToolExecutionMiddlewareRegistryToken,
      BeforeToolCallHookRegistryToken,
    ],
  }, (context) => {
    const evolution = new SystemEvolutionManager();
    context.provide(ToolCatalogToken, new DefaultToolCatalog(evolution));
    context.provide(EvolutionManagerToken, evolution);
    context.provide(
      ToolExecutionMiddlewareRegistryToken,
      createToolExecutionMiddlewareRegistry(),
    );
    context.provide(
      BeforeToolCallHookRegistryToken,
      createBeforeToolCallHookRegistry(),
    );
  });
}
