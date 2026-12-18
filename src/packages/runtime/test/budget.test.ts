import { describe, expect, it } from "bun:test";
import { cacheHitRate, estimateCost, sumUsage } from "@vibeharness/sdk";
import type { AgentEvent, AgentLoop } from "@vibeharness/loop";
import type { ModelProvider } from "@vibeharness/model";
import { RunBudget, UsageMeter } from "../src/budget.js";
import { runtimeWithLoop } from "./fakes.js";

it("treats explicit null budget values as unlimited", () => {
  const budget = new RunBudget({ maxTokens: null, maxToolCalls: null, deadlineMs: null }, new UsageMeter());
  budget.countToolCall();
  expect(budget.exhausted()).toBeUndefined();
});

/** A provider that reports the same usage on every call, then one text delta. */
function usageProvider(): ModelProvider {
  return {
    id: "metered",
    async listModels() {
      return [];
    },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: "metered" };
    },
    async *generate() {
      yield { type: "usage" as const, inputTokens: 8, outputTokens: 4, cacheReadTokens: 2 };
      yield { type: "text_delta" as const, text: "ok" };
      yield { type: "done" as const };
    },
  };
}

/** Loop that asks the model twice and forwards usage upward. */
const twoRounds: AgentLoop = {
  id: "two-rounds",
  async *run(_input, capabilities) {
    for (let index = 0; index < 2; index += 1) {
      yield { type: "iteration", index };
      for await (const event of capabilities.model.generate({ messages: [] })) {
        if (event.type === "usage" || event.type === "text_delta") yield event;
      }
    }
    yield { type: "done", runId: "loop" };
  },
  async cancel() {},
  async dispose() {},
};

async function collect(iterable: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

describe("run usage accounting", () => {
  it("counts provider usage even without a budget", async () => {
    const runtime = await runtimeWithLoop(twoRounds, { model: usageProvider() });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-usage" }));
      expect(events.map((event) => event.type)).toEqual(["iteration", "usage", "text_delta", "iteration", "usage", "text_delta", "done"]);
      expect(runtime.usage("run-usage")).toEqual({ inputTokens: 16, outputTokens: 8, cacheReadTokens: 4 });
      expect(events.filter((event) => event.type === "budget_exhausted")).toEqual([]);
    } finally {
      await runtime.dispose();
    }
  });

  it("includes cached prompt tokens in the run token budget", async () => {
    const runtime = await runtimeWithLoop(twoRounds, { model: usageProvider() });
    try {
      const events = await collect(runtime.run({
        sessionId: "s1",
        message: "hi",
        runId: "run-cache-budget",
        budget: { maxTokens: 13 },
      }));

      expect(events.map((event) => event.type)).toEqual([
        "iteration",
        "usage",
        "budget_exhausted",
      ]);
      expect(events.at(-1)).toMatchObject({ reason: "tokens", used: 14, limit: 13 });
      expect(runtime.usage("run-cache-budget")).toEqual({
        inputTokens: 8,
        outputTokens: 4,
        cacheReadTokens: 2,
      });
    } finally {
      await runtime.dispose();
    }
  });

  it("meters provider-native compaction and enforces the token budget before generation", async () => {
    const model: ModelProvider = {
      id: "native-compaction-metered",
      async listModels() { return []; },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: this.id };
      },
      async *generate() {
        throw new Error("Generation should not run after compaction exhausts the budget.");
      },
      async compact() {
        return {
          messages: [{ role: "user", content: "Compacted." }],
          usage: { inputTokens: 8, outputTokens: 4 },
        };
      },
    };
    const loop: AgentLoop = {
      id: "native-compaction-loop",
      async *run(_input, capabilities) {
        await capabilities.model.compact?.({ messages: [] });
        yield { type: "done", runId: "native-compaction" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, { model });
    try {
      const events = await collect(runtime.run({
        sessionId: "s1",
        message: "hi",
        runId: "run-native-compaction",
        budget: { maxTokens: 10 },
      }));
      expect(events).toMatchObject([
        { type: "budget_exhausted", reason: "tokens", used: 12, limit: 10 },
      ]);
      expect(runtime.usage("run-native-compaction")).toEqual({ inputTokens: 8, outputTokens: 4 });
    } finally {
      await runtime.dispose();
    }
  });

  it("stamps usage events with the kernel envelope", async () => {
    const runtime = await runtimeWithLoop(twoRounds, { model: usageProvider() });
    try {
      const stamped = [];
      for await (const event of runtime.run({ sessionId: "s1", message: "hi", runId: "run-seq" })) stamped.push(event);
      const usage = stamped.find((event) => event.type === "usage");
      expect(usage?.runId).toBe("run-seq");
      expect(usage?.seq).toBe(2);
      expect(typeof usage?.ts).toBe("number");
    } finally {
      await runtime.dispose();
    }
  });

  it("stops before the next model call once the token budget is spent", async () => {
    const runtime = await runtimeWithLoop(twoRounds, { model: usageProvider() });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-tokens", budget: { maxTokens: 10 } }));
      expect(events.map((event) => event.type)).toEqual(["iteration", "usage", "budget_exhausted"]);
      expect(events.at(-1)).toMatchObject({ type: "budget_exhausted", reason: "tokens", used: 14, limit: 10 });
      expect(runtime.usage("run-tokens").inputTokens).toBe(8);
    } finally {
      await runtime.dispose();
    }
  });

  it("counts tool calls against the budget", async () => {
    const loop: AgentLoop = {
      id: "tool-user",
      async *run(input, capabilities) {
        yield { type: "iteration", index: 0 };
        const result = await capabilities.tools.execute("read", {}, { runId: "run-tools", sessionId: input.sessionId }, "task");
        yield { type: "tool_result", tool: "read", callId: "c1", result: result.content };
        yield { type: "done", runId: "loop" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop);
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-tools", budget: { maxToolCalls: 1 } }));
      expect(events.map((event) => event.type)).toEqual(["iteration", "tool_result", "budget_exhausted"]);
      expect(events.at(-1)).toMatchObject({ reason: "tool_calls", used: 1, limit: 1 });
    } finally {
      await runtime.dispose();
    }
  });

  it("honours a deadline", async () => {
    const runtime = await runtimeWithLoop(twoRounds, { model: usageProvider() });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-deadline", budget: { deadlineMs: 0 } }));
      expect(events.at(-1)).toMatchObject({ type: "budget_exhausted", reason: "deadline", limit: 0 });
      expect(events.some((event) => event.type === "done")).toBe(false);
    } finally {
      await runtime.dispose();
    }
  });

  it("turns a budget rejection thrown into the loop into an event", async () => {
    const loop: AgentLoop = {
      id: "unchecked",
      async *run(_input, capabilities) {
        for (let index = 0; index < 3; index += 1) {
          for await (const _event of capabilities.model.generate({ messages: [] })) {
            // Deliberately never yields upward: the runtime must still stop the run.
          }
        }
        yield { type: "done", runId: "loop" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, { model: usageProvider() });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-throw", budget: { maxTokens: 10 } }));
      expect(events.map((event) => event.type)).toEqual(["budget_exhausted"]);
      expect(events[0]).toMatchObject({ reason: "tokens", used: 14, limit: 10 });
      expect(runtime.activeRun("s1")).toBeUndefined();
    } finally {
      await runtime.dispose();
    }
  });
});

describe("usage helpers", () => {
  it("sums entries and keeps unreported cache fields absent", () => {
    const total = sumUsage([
      { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3 },
      { inputTokens: 2, outputTokens: 1 },
    ]);
    expect(total).toEqual({ inputTokens: 12, outputTokens: 6, cacheReadTokens: 3 });
    expect(sumUsage([])).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it("computes the cache hit rate over prompt tokens", () => {
    expect(cacheHitRate({ inputTokens: 50, outputTokens: 1, cacheReadTokens: 50 })).toBe(0.5);
    expect(cacheHitRate({
      inputTokens: 50,
      outputTokens: 1,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
    })).toBe(0.4);
    expect(cacheHitRate({ inputTokens: 10, outputTokens: 1 })).toBe(0);
    expect(cacheHitRate({ inputTokens: 0, outputTokens: 0 })).toBe(0);
  });

  it("estimates cost from caller-supplied prices", () => {
    const prices = { inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3 };
    expect(estimateCost({ inputTokens: 1_000_000, outputTokens: 0 }, prices)).toBeCloseTo(3, 10);
    expect(estimateCost({ inputTokens: 0, outputTokens: 1_000_000 }, prices)).toBeCloseTo(15, 10);
    expect(estimateCost({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 }, prices)).toBeCloseTo(0.3, 10);
    expect(estimateCost({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1_000_000 }, prices)).toBeCloseTo(3, 10);
  });
});
