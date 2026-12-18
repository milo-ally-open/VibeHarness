import { describe, expect, it } from "bun:test";
import { type PluginDefinition } from "@vibeharness/system";
import { AgentLoopToken, type AgentCapabilities, type AgentLoop } from "@vibeharness/loop";
import { ModelProviderToken, type ModelProvider } from "@vibeharness/model";
import { ContextManagerToken, SessionStoreToken, type ContextManager, type Session, type SessionStore } from "@vibeharness/context";
import {
  ToolCatalogToken,
  ToolExecutionMiddlewareRegistryToken,
  type Tool,
  type ToolCatalog,
  type ToolExecutionContext,
  type ToolObservation,
  type ToolExecutionMiddlewareRegistry,
  type ToolResult,
  type ToolSurface,
} from "@vibeharness/tool";
import { createRuntime } from "../src/index.js";

const passthroughSchema = {
  safeParse: (value: unknown) => ({ success: true as const, data: value }),
} as unknown as Tool["definition"]["inputSchema"];

function makeTool(
  name: string,
  surface: ToolSurface,
  usage?: ToolResult["usage"],
  billing?: ToolResult["billing"],
): Tool<unknown> {
  return {
    id: name,
    definition: { name, description: name, inputSchema: passthroughSchema, surface },
    program: {
      describe: () => ({ toolId: name, version: "1", capabilities: [], constraints: [] }),
      inspect: () => ({}),
      propose: () => { throw new Error("Not programmable."); },
      validate: () => ({ valid: false, issues: [] }),
    },
    execute: async () => ({
      content: `ran ${name}`,
      ...(usage === undefined ? {} : { usage }),
      ...(billing === undefined ? {} : { billing }),
    }),
  };
}

/** Ignores the requested surface on purpose: only the scoped view can enforce the boundary. */
class PermissiveCatalog implements ToolCatalog {
  readonly #tools = new Map<string, Tool<unknown>>();

  register<Args>(tool: Tool<Args>): { dispose(): void } {
    const stored = tool as unknown as Tool<unknown>;
    this.#tools.set(tool.definition.name, stored);
    return { dispose: () => { this.#tools.delete(tool.definition.name); } };
  }

  list(surface: ToolSurface = "task"): readonly Tool<unknown>[] {
    return [...this.#tools.values()].filter((tool) => (tool.definition.surface ?? "task") === surface);
  }

  async replace<Args>(): Promise<void> {
    throw new Error("Not supported in this test catalog.");
  }

  async execute(name: string, args: unknown, context: ToolExecutionContext): Promise<ToolResult> {
    const tool = this.#tools.get(name);
    if (!tool) return { content: `unknown tool ${name}`, isError: true };
    return tool.execute(args, context);
  }

  observations(): readonly ToolObservation[] {
    return [...this.#tools.keys()].map((toolId) => ({ toolId, runId: "seed", succeeded: true, summary: toolId, at: new Date(0) }));
  }
}

describe("tool surface separation", () => {
  it("gives the loop separate task and meta authorities", async () => {
    const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
    const sessions: SessionStore = {
      async get() { return session; },
      async getOrCreate() { return session; },
      async append() { return session; },
      async setPlan(_sessionId, plan) { return { ...session, ...(plan === undefined ? {} : { plan }) }; },
    };
    const contextManager: ContextManager = { prepare: (context) => context };
    const model: ModelProvider = {
      id: "fake",
      async listModels() { return []; },
      async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: "fake" }; },
      async *generate() { yield { type: "done" as const }; },
    };

    let captured: AgentCapabilities | undefined;
    const loop: AgentLoop = {
      id: "capture",
      run(_input, capabilities) {
        captured = capabilities;
        return (async function* () { yield { type: "done" as const, runId: "run-1" }; })();
      },
      async cancel() {},
      async dispose() {},
    };

    const plugin: PluginDefinition = {
      name: "surface.test",
      version: "1",
      provides: [ModelProviderToken, ToolCatalogToken, ToolExecutionMiddlewareRegistryToken, SessionStoreToken, ContextManagerToken, AgentLoopToken],
      apply(context) {
        const catalog = new PermissiveCatalog();
        catalog.register(makeTool("read", "task"));
        catalog.register(makeTool("enhance", "meta"));
        const middlewareRegistry: ToolExecutionMiddlewareRegistry = {
          register: () => ({ dispose() {} }),
          list: () => [async (call, next) => {
            const result = await next();
            return call.tool === "read"
              ? { ...result, content: `${result.content} after hook` }
              : result;
          }],
        };
        context.provide(ModelProviderToken, model);
        context.provide(ToolCatalogToken, catalog);
        context.provide(ToolExecutionMiddlewareRegistryToken, middlewareRegistry);
        context.provide(SessionStoreToken, sessions);
        context.provide(ContextManagerToken, contextManager);
        context.provide(AgentLoopToken, loop);
      },
    };

    const runtime = await createRuntime({ plugins: [{ plugin }] });
    for await (const _event of runtime.run({ sessionId: "s1", message: "hello" })) {
      // Drain the loop.
    }
    if (!captured) throw new Error("The loop never received agent capabilities.");

    expect(captured.tools).not.toBe(captured.metaTools);
    expect(captured.tools.list().map((tool) => tool.definition.name)).toEqual(["read"]);
    expect(captured.metaTools.list().map((tool) => tool.definition.name)).toEqual(["enhance"]);
    expect(() => captured?.tools.list("meta")).toThrow("task surface cannot access 'meta' tools");
    expect(() => captured?.tools.register(makeTool("injected", "task"))).toThrow("read-only");
    expect(captured.tools.observations().map((observation) => observation.toolId)).toEqual(["read"]);

    const executionContext: ToolExecutionContext = { runId: "run-1", sessionId: "s1" };
    await expect(captured.tools.execute("enhance", {}, executionContext)).resolves.toEqual({
      content: "Tool 'enhance' is not available on the task surface.",
      isError: true,
    });
    await expect(captured.metaTools.execute("read", {}, executionContext)).resolves.toEqual({
      content: "Tool 'read' is not available on the meta surface.",
      isError: true,
    });
    await expect(captured.tools.execute("read", {}, executionContext)).resolves.toEqual({
      content: "ran read after hook",
    });
    await expect(captured.metaTools.execute("enhance", {}, executionContext)).resolves.toEqual({ content: "ran enhance" });

    await runtime.dispose();
  });

  it("meters usage reported by a tool side request", async () => {
    const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
    const sessions: SessionStore = {
      async get() { return session; },
      async getOrCreate() { return session; },
      async append() { return session; },
      async setPlan(_sessionId, plan) { return { ...session, ...(plan === undefined ? {} : { plan }) }; },
    };
    const contextManager: ContextManager = { prepare: (context) => context };
    const model: ModelProvider = {
      id: "fake",
      async listModels() { return []; },
      async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: "fake" }; },
      async *generate() { yield { type: "done" as const }; },
    };
    let tools: AgentCapabilities["tools"] | undefined;
    const loop: AgentLoop = {
      id: "capture",
      run(_input, capabilities) {
        tools = capabilities.tools;
        return (async function* () { yield { type: "done" as const, runId: "run-usage" }; })();
      },
      async cancel() {},
      async dispose() {},
    };
    const plugin: PluginDefinition = {
      name: "tool-usage.test",
      version: "1",
      provides: [ModelProviderToken, ToolCatalogToken, SessionStoreToken, ContextManagerToken, AgentLoopToken],
      apply(context) {
        const catalog = new PermissiveCatalog();
        catalog.register(makeTool("read", "task", {
          inputTokens: 120,
          outputTokens: 30,
          cacheReadTokens: 20,
        }, { requests: 1 }));
        context.provide(ModelProviderToken, model);
        context.provide(ToolCatalogToken, catalog);
        context.provide(SessionStoreToken, sessions);
        context.provide(ContextManagerToken, contextManager);
        context.provide(AgentLoopToken, loop);
      },
    };
    const runtime = await createRuntime({ plugins: [{ plugin }] });
    try {
      for await (const _event of runtime.run({
        sessionId: "s1",
        runId: "run-usage",
        message: "hello",
      })) {}
      if (!tools) throw new Error("The loop did not receive tools.");
      const result = await tools.execute("read", {}, { runId: "run-usage", sessionId: "s1" });
      expect(result.billing).toEqual({ requests: 1 });
      expect(runtime.usage("run-usage")).toEqual({
        inputTokens: 120,
        outputTokens: 30,
        cacheReadTokens: 20,
      });
    } finally {
      await runtime.dispose();
    }
  });
});
