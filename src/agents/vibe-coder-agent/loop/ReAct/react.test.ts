import { expect, it } from "bun:test";
import {
  ModelProviderToken,
  SessionStoreToken,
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
import { SteeringQueueToken, steeringQueue } from "../Steering/steeringQueue.js";

type ToolRun = (name: string) => Promise<void>;

async function createLoopRuntime(
  calls: readonly ModelToolCall[],
  runTool: ToolRun,
  firstResponseGate?: Promise<void>,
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
      if (calls.length === 0 && !generatedFinalAnswer) {
        generatedFinalAnswer = true;
        yield { type: "text_delta", text: "Initial response." };
        await firstResponseGate;
        yield { type: "done", stopReason: "end_turn" };
        return;
      }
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
      { plugin: steeringQueue },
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

it("delivers queued steering as a new user message before the turn ends", async () => {
  let releaseFirstResponse!: () => void;
  const firstResponseGate = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });
  const runtime = await createLoopRuntime([], async () => {}, firstResponseGate);
  const queue = runtime.get(SteeringQueueToken);
  const sessionId = "react-loop-steer-test";
  queue.begin(sessionId);

  try {
    const events = [];
    let queued = false;
    const stream = runtime.run({ sessionId, message: "Start a task." });
    for await (const event of stream) {
      events.push(event);
      if (event.type === "text_delta" && !queued) {
        queued = true;
        expect(queue.enqueue(sessionId, "Also inspect the failing test.")).toBe("accepted");
        releaseFirstResponse();
      }
    }

    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    expect(session.messages).toContainEqual({
      role: "user",
      content: "Also inspect the failing test.",
    });
    expect(events.filter((event) => event.type === "iteration")).toHaveLength(2);
    expect(events.some((event) => event.type === "done")).toBe(true);
  } finally {
    queue.finish(sessionId);
    await runtime.dispose();
  }
});
