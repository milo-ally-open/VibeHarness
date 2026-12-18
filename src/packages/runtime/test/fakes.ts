import type { Session, SessionStore, CompactionPolicy } from "@vibeharness/context";
import type { ContextManager } from "@vibeharness/context";
import { CompactionPolicyToken, ContextManagerToken, SessionStoreToken } from "@vibeharness/context";
import { AgentLoopToken, SubagentRunnerToken, type AgentLoop, type SubagentRunner } from "@vibeharness/loop";
import { ModelProviderToken, ProviderPolicyToken, type ModelProvider, type ProviderPolicy } from "@vibeharness/model";
import {
  BeforeToolCallHookRegistryToken,
  ToolApprovalPolicyToken,
  ToolCatalogToken,
  type BeforeToolCallHookRegistry,
  type Tool,
  type ToolApprovalPolicy,
  type ToolCatalog,
  type ToolExecutionContext,
  type ToolObservation,
  type ToolResult,
  type ToolSurface,
} from "@vibeharness/tool";
import { createRuntime, type AgentRuntime } from "../src/index.js";

export const passthroughSchema = {
  safeParse: (value: unknown) => ({ success: true as const, data: value }),
} as unknown as Tool["definition"]["inputSchema"];

export function makeTool(name: string, surface: ToolSurface = "task"): Tool<unknown> {
  return {
    id: name,
    definition: { name, description: name, inputSchema: passthroughSchema, surface },
    program: {
      describe: () => ({ toolId: name, version: "1", capabilities: [], constraints: [] }),
      inspect: () => ({}),
      propose: () => {
        throw new Error("Not programmable.");
      },
      validate: () => ({ valid: false, issues: [] }),
    },
    execute: async () => ({ content: `ran ${name}` }),
  };
}

/** A tool whose schema rejects arguments that lack `requiredKey`, so validation order is observable. */
export function makeStrictTool(name: string, requiredKey = "path"): Tool<unknown> {
  const base = makeTool(name);
  const inputSchema = {
    safeParse: (value: unknown) =>
      typeof value === "object" && value !== null && requiredKey in value
        ? { success: true as const, data: value }
        : { success: false as const, error: new Error(`\`${requiredKey}\` is required.`) },
  } as unknown as Tool["definition"]["inputSchema"];
  return { ...base, definition: { ...base.definition, inputSchema } };
}

export class FakeCatalog implements ToolCatalog {
  readonly #tools = new Map<string, Tool<unknown>>();
  /** Names the catalog was actually asked to execute; approval tests assert this stays empty. */
  readonly executed: string[] = [];

  register<Args>(tool: Tool<Args>): { dispose(): void } {
    const stored = tool as unknown as Tool<unknown>;
    this.#tools.set(tool.definition.name, stored);
    return {
      dispose: () => {
        this.#tools.delete(tool.definition.name);
      },
    };
  }

  list(surface: ToolSurface = "task"): readonly Tool<unknown>[] {
    return [...this.#tools.values()].filter((tool) => (tool.definition.surface ?? "task") === surface);
  }

  async replace<Args>(): Promise<void> {
    throw new Error("Not supported in this test catalog.");
  }

  async execute(name: string, args: unknown, context: ToolExecutionContext): Promise<ToolResult> {
    const tool = this.#tools.get(name);
    if (tool === undefined) return { content: `unknown tool ${name}`, isError: true };
    this.executed.push(name);
    return tool.execute(args, context);
  }

  observations(): readonly ToolObservation[] {
    return [...this.#tools.keys()].map((toolId) => ({ toolId, runId: "seed", succeeded: true, summary: toolId, at: new Date(0) }));
  }
}

export function fakeSessions(): SessionStore {
  const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
  return {
    async get() {
      return session;
    },
    async getOrCreate() {
      return session;
    },
    async append() {
      return session;
    },
    async setPlan(_sessionId, plan) {
      return { ...session, ...(plan === undefined ? {} : { plan }) };
    },
  };
}

export const passthroughContext: ContextManager = { prepare: (context) => context };

export function fakeModel(): ModelProvider {
  return {
    id: "fake",
    async listModels() {
      return [];
    },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: "fake" };
    },
    async *generate() {
      yield { type: "done" as const };
    },
  };
}

/** A runtime with every service stubbed except the loop under test. */
export interface TestServices {
  readonly model?: ModelProvider;
  readonly catalog?: ToolCatalog;
  readonly sessions?: SessionStore;
  readonly contextManager?: ContextManager;
  readonly approval?: ToolApprovalPolicy;
  readonly beforeCallHooks?: BeforeToolCallHookRegistry;
  readonly compaction?: CompactionPolicy;
  readonly providerPolicy?: ProviderPolicy;
  readonly subagents?: SubagentRunner;
}

export async function runtimeWithLoop(
  loop: AgentLoop,
  services: TestServices = {},
): Promise<AgentRuntime> {
  const catalog = services.catalog ?? new FakeCatalog();
  catalog.register(makeTool("read", "task"));
  return createRuntime({
    plugins: [
      {
        plugin: {
          name: "test.services",
          version: "1",
          provides: [
            ModelProviderToken,
            ToolCatalogToken,
            SessionStoreToken,
            ContextManagerToken,
            AgentLoopToken,
            ...(services.approval === undefined ? [] : [ToolApprovalPolicyToken]),
            ...(services.beforeCallHooks === undefined ? [] : [BeforeToolCallHookRegistryToken]),
            ...(services.compaction === undefined ? [] : [CompactionPolicyToken]),
            ...(services.providerPolicy === undefined ? [] : [ProviderPolicyToken]),
            ...(services.subagents === undefined ? [] : [SubagentRunnerToken]),
          ],
          apply(context) {
            context.provide(ModelProviderToken, services.model ?? fakeModel());
            context.provide(ToolCatalogToken, catalog);
            context.provide(SessionStoreToken, services.sessions ?? fakeSessions());
            context.provide(ContextManagerToken, services.contextManager ?? passthroughContext);
            context.provide(AgentLoopToken, loop);
            if (services.approval !== undefined) context.provide(ToolApprovalPolicyToken, services.approval);
            if (services.beforeCallHooks !== undefined) {
              context.provide(BeforeToolCallHookRegistryToken, services.beforeCallHooks);
            }
            if (services.compaction !== undefined) context.provide(CompactionPolicyToken, services.compaction);
            if (services.providerPolicy !== undefined) context.provide(ProviderPolicyToken, services.providerPolicy);
            if (services.subagents !== undefined) context.provide(SubagentRunnerToken, services.subagents);
          },
        },
      },
    ],
  });
}
