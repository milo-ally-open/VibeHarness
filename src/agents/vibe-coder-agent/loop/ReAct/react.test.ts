import { expect, it } from "bun:test";
import {
  ModelProviderToken,
  ToolCatalogToken,
  createContextWindow,
  createRuntime,
  createSessionStore,
  createToolCatalog,
  definePlugin,
  defineTool,
  type AgentRuntime,
  type ModelProvider,
  type ModelToolCall,
} from "@vibeharness/sdk";
import { z } from "zod";
import { reactLoop } from "../module.js";

type ToolRun = (name: string) => Promise<void>;

async function createLoopRuntime(
  calls: readonly ModelToolCall[],
  runTool: ToolRun,
): Promise<AgentRuntime> {
  let generatedFinalAnswer = false;
  const model: ModelProvider = {
    id: "react-loop-test-model",
    async listModels() {
      return [{
        id: "test-model",
        displayName: "Test model",
        provider: this.id,
        supportsTools: true,
      }];
    },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: "Test model",
        provider: this.id,
        supportsTools: true,
      };
    },
    async *generate() {
      if (generatedFinalAnswer) {
        yield { type: "text_delta", text: "Finished." };
        yield { type: "done", stopReason: "end_turn" };
        return;
      }

      generatedFinalAnswer = true;
      for (const call of calls) {
        yield { type: "tool_call", ...call };
      }
      yield { type: "done", stopReason: "tool_use" };
    },
  };

  const toolsPlugin = definePlugin({
    name: "react-loop-test.tools",
    version: "1",
    inject: [ToolCatalogToken],
  }, (context) => {
    const catalog = context.get(ToolCatalogToken);
    const registrations = calls.map((call) => {
      const tool = defineTool({
        definition: {
          name: call.name,
          description: `Test tool ${call.name}.`,
          inputSchema: z.object({}),
          readOnly: call.name !== "write",
          parallelSafe: call.name !== "write",
        },
        execute: async () => {
          await runTool(call.name);
          return { content: call.name };
        },
      });

      return catalog.register(tool, {
        pluginName: context.plugin.name,
        instanceId: context.plugin.instanceId,
        isActive: () => context.isActive,
      });
    });

    return () => {
      for (const registration of registrations) registration.dispose();
    };
  });

  return createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "react-loop-test.catalog", version: "1" }) },
      { plugin: createSessionStore({ name: "react-loop-test.sessions", version: "1" }) },
      {
        plugin: createContextWindow({ name: "react-loop-test.context", version: "1" }),
        config: { maxMessages: 80 },
      },
      {
        plugin: definePlugin({
          name: "react-loop-test.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => {
          context.provide(ModelProviderToken, model);
        }),
      },
      { plugin: toolsPlugin },
      { plugin: reactLoop, config: {} },
    ],
  });
}

async function runTurn(runtime: AgentRuntime) {
  const events = [];
  for await (const event of runtime.run({
    sessionId: "react-loop-test-session",
    message: "Run the requested tools.",
  })) {
    events.push(event);
  }
  return events;
}

it("runs read-only parallel-safe tool calls concurrently and keeps result order", async () => {
  let activeCalls = 0;
  let peakConcurrency = 0;
  const calls: ModelToolCall[] = [
    { id: "read-1", name: "read-one", arguments: {} },
    { id: "read-2", name: "read-two", arguments: {} },
  ];
  const runtime = await createLoopRuntime(calls, async () => {
    activeCalls += 1;
    peakConcurrency = Math.max(peakConcurrency, activeCalls);
    await Promise.resolve();
    activeCalls -= 1;
  });

  try {
    const events = await runTurn(runtime);
    const results = events.filter((event) => event.type === "tool_result");

    expect(peakConcurrency).toBe(2);
    expect(results.map((event) => event.type === "tool_result" ? event.callId : "")).toEqual([
      "read-1",
      "read-2",
    ]);
  } finally {
    await runtime.dispose();
  }
});

it("keeps a mixed read and write batch serial", async () => {
  let activeCalls = 0;
  let peakConcurrency = 0;
  const started: string[] = [];
  const calls: ModelToolCall[] = [
    { id: "read-1", name: "read-one", arguments: {} },
    { id: "write-1", name: "write", arguments: {} },
    { id: "read-2", name: "read-two", arguments: {} },
  ];
  const runtime = await createLoopRuntime(calls, async (name) => {
    started.push(name);
    activeCalls += 1;
    peakConcurrency = Math.max(peakConcurrency, activeCalls);
    await Promise.resolve();
    activeCalls -= 1;
  });

  try {
    await runTurn(runtime);

    expect(started).toEqual(["read-one", "write", "read-two"]);
    expect(peakConcurrency).toBe(1);
  } finally {
    await runtime.dispose();
  }
});
