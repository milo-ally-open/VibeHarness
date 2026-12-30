import { describe, expect, it } from "bun:test";
import type { AgentEvent, AgentEventPayload, AgentLoop } from "@vibeharness/loop";
import type {
  ModelEvent,
  ModelFallbackPolicy,
  ModelProvider,
  ModelRequest,
} from "@vibeharness/model";
import { classifyProviderError, ProviderError } from "@vibeharness/model";
import { MeteredModelProvider, UsageMeter } from "../src/budget.js";
import type { CompactionPolicy, CompactionRequest, ContextManager, Session, SessionStore } from "@vibeharness/context";
import type { ConversationMessage } from "@vibeharness/model";
import type { ToolApprovalPolicy } from "@vibeharness/tool";
import { FakeCatalog, makeStrictTool, runtimeWithLoop } from "./fakes.js";

function toolLoop(toolName = "read"): AgentLoop {
  return {
    id: "tool-loop",
    async *run(input, capabilities) {
      yield { type: "iteration", index: 0 };
      const result = await capabilities.tools.execute(toolName, {}, { runId: input.runId ?? "local", sessionId: input.sessionId }, "task");
      yield {
        type: "tool_result",
        tool: toolName,
        callId: "c1",
        result: result.content,
        ...(result.isError === true ? { isError: true } : {}),
      };
      yield { type: "done", runId: input.runId ?? "local" };
    },
    async cancel() {},
    async dispose() {},
  };
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

describe("tool approval policy", () => {
  it("denies a tool call before it reaches the catalog", async () => {
    const catalog = new FakeCatalog();
    const runtime = await runtimeWithLoop(toolLoop(), { approval: { decide: () => "deny" }, catalog });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-deny" }));
      const result = events.find((event) => event.type === "tool_result");
      expect(result).toMatchObject({ isError: true });
      expect(result?.type === "tool_result" ? result.result : "").toContain("denied");
      expect(catalog.executed).toEqual([]);
    } finally {
      await runtime.dispose();
    }
  });

  it("lets an allowed call through", async () => {
    const runtime = await runtimeWithLoop(toolLoop(), { approval: { decide: () => "allow" } });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-allow" }));
      const result = events.find((event) => event.type === "tool_result");
      expect(result?.type === "tool_result" ? result.result : "").toBe("ran read");
      expect(result?.type === "tool_result" ? result.isError : true).toBeUndefined();
    } finally {
      await runtime.dispose();
    }
  });

  it("treats an unresolved ask as a host-side block", async () => {
    const catalog = new FakeCatalog();
    const runtime = await runtimeWithLoop(toolLoop(), { approval: { decide: () => "ask" }, catalog });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-ask" }));
      const result = events.find((event) => event.type === "tool_result");
      expect(result).toMatchObject({ isError: true });
      expect(result?.type === "tool_result" ? result.result : "").toContain("requires host approval");
      expect(catalog.executed).toEqual([]);
    } finally {
      await runtime.dispose();
    }
  });

  it("does not spend the tool-call budget on a denied call", async () => {
    const catalog = new FakeCatalog();
    let decisions = 0;
    const approval: ToolApprovalPolicy = { decide: () => (++decisions === 1 ? "deny" : "allow") };
    const loop: AgentLoop = {
      id: "twice-loop",
      async *run(input, capabilities) {
        const contents: string[] = [];
        for (let call = 0; call < 2; call += 1) {
          const result = await capabilities.tools.execute("read", {}, { runId: "run-gated-budget", sessionId: input.sessionId }, "task");
          contents.push(result.content);
        }
        yield { type: "tool_result", tool: "read", callId: "c1", result: contents.join(" | ") };
        yield { type: "done", runId: "run-gated-budget" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, { approval, catalog });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-gated-budget", budget: { maxToolCalls: 1 } }));
      const result = events.find((event) => event.type === "tool_result");
      const reported = result?.type === "tool_result" ? result.result : "";
      // The denied call must not consume the single allowed tool call: the second call still runs.
      expect(reported).toContain("denied");
      expect(reported).toContain("ran read");
      expect(catalog.executed).toEqual(["read"]);
      expect(events.at(-1)).toMatchObject({ type: "budget_exhausted", reason: "tool_calls", used: 1, limit: 1 });
    } finally {
      await runtime.dispose();
    }
  });

  it("validates arguments before asking the approval policy", async () => {
    const catalog = new FakeCatalog();
    catalog.register(makeStrictTool("strict"));
    const seen: unknown[] = [];
    const approval: ToolApprovalPolicy = {
      decide: ({ arguments: args }) => {
        seen.push(args);
        return "allow";
      },
    };
    const loop: AgentLoop = {
      id: "strict-loop",
      async *run(input, capabilities) {
        const executionContext = { runId: "run-validate", sessionId: input.sessionId };
        const rejected = await capabilities.tools.execute("strict", {}, executionContext, "task");
        const accepted = await capabilities.tools.execute("strict", { path: "notes.txt" }, executionContext, "task");
        yield { type: "tool_result", tool: "strict", callId: "c1", result: rejected.content, isError: true };
        yield { type: "tool_result", tool: "strict", callId: "c2", result: accepted.content };
        yield { type: "done", runId: "run-validate" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, { approval, catalog });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-validate" }));
      const results = events.filter((event) => event.type === "tool_result");
      const rejected = results[0];
      const accepted = results[1];
      expect(rejected?.type === "tool_result" ? rejected.result : "").toContain("Invalid arguments");
      expect(rejected?.type === "tool_result" ? rejected.isError : false).toBe(true);
      expect(accepted?.type === "tool_result" ? accepted.result : "").toBe("ran strict");
      expect(seen).toEqual([{ path: "notes.txt" }]);
      expect(catalog.executed).toEqual(["strict"]);
    } finally {
      await runtime.dispose();
    }
  });
});

describe("provider retry policy", () => {
  it("routes rate limits and server failures to fallback without same-provider retries", async () => {
    for (const kind of ["rate_limit", "server"] as const) {
      const calls: string[] = [];
      const model: ModelProvider = {
        id: `primary-${kind}`,
        async listModels() { return []; },
        async resolveModel(modelId) {
          return { id: modelId, displayName: modelId, provider: this.id };
        },
        async *generate(request) {
          const modelId = request.model ?? "primary/model";
          calls.push(modelId);
          if (modelId === "primary/model") {
            throw new ProviderError(kind, `${kind} response`, {
              status: kind === "rate_limit" ? 429 : 503,
            });
          }
          yield { type: "text_delta", text: "fallback" };
          yield { type: "done" };
        },
      };
      const fallback: ModelFallbackPolicy = {
        enabled: () => true,
        async candidates() { return [{ model: "backup/model", provider: "backup" }]; },
      };
      const metered = new MeteredModelProvider(
        model,
        new UsageMeter(),
        undefined,
        {
          retry: {
            attempts: 5,
            delaysMs: [2_000, 4_000, 8_000, 16_000],
            kinds: ["timeout", "network"],
          },
        },
        undefined,
        undefined,
        fallback,
      );

      const events = await collect(metered.generate({
        model: "primary/model",
        messages: [],
        metadata: { runId: `fallback-${kind}` },
      }));

      expect(calls).toEqual(["primary/model", "backup/model"]);
      expect(events.some((event) => event.type === "provider_retry")).toBe(false);
      expect(events).toContainEqual(expect.objectContaining({
        type: "model_fallback",
        reason: kind,
      }));
    }
  });

  it("classifies server statuses separately from transport failures", () => {
    expect(classifyProviderError({ status: 408 })).toBe("timeout");
    expect(classifyProviderError({ status: 429 })).toBe("rate_limit");
    expect(classifyProviderError({ status: 503 })).toBe("server");
    expect(classifyProviderError(new Error("fetch failed"))).toBe("network");
  });

  it("retries a clean transient failure before any output", async () => {
    let calls = 0;
    const model: ModelProvider = {
      id: "flaky",
      async listModels() {
        return [];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: "flaky" };
      },
      async *generate(): AsyncIterable<ModelEvent> {
        calls += 1;
        if (calls === 1) {
          yield { type: "usage", inputTokens: 99, outputTokens: 0 };
          throw new ProviderError("rate_limit", "429", { status: 429 });
        }
        yield { type: "usage", inputTokens: 2, outputTokens: 1 };
        yield { type: "text_delta", text: "ok" };
        yield { type: "done" };
      },
    };
    const loop: AgentLoop = {
      id: "model-loop",
      async *run(_input, capabilities) {
        for await (const event of capabilities.model.generate({ messages: [] })) {
          if (event.type === "text_delta") yield { type: "text_delta", text: event.text };
          if (event.type === "provider_retry") yield event;
        }
        yield { type: "done", runId: "run-retry" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      model,
      providerPolicy: { retry: { attempts: 2, delaysMs: [] } },
    });
    try {
      const events = await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-retry" }));
      expect(events.some((event) => event.type === "text_delta" && event.text === "ok")).toBe(true);
      expect(events).toContainEqual(expect.objectContaining({
        type: "provider_retry",
        phase: "started",
        attempt: 2,
        maxAttempts: 2,
      }));
      expect(events).toContainEqual(expect.objectContaining({
        type: "provider_retry",
        phase: "recovered",
        attempt: 2,
        maxAttempts: 2,
      }));
      expect(runtime.usage("run-retry")).toEqual({ inputTokens: 2, outputTokens: 1 });
      expect(calls).toBe(2);
    } finally {
      await runtime.dispose();
    }
  });

  it("does not retry non-retryable failures", async () => {
    let calls = 0;
    const model: ModelProvider = {
      id: "broken",
      async listModels() {
        return [];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: "broken" };
      },
      async *generate(): AsyncIterable<ModelEvent> {
        calls += 1;
        throw new ProviderError("auth", "invalid key", { status: 401 });
      },
    };
    const loop: AgentLoop = {
      id: "failing",
      async *run(_input, capabilities) {
        for await (const _event of capabilities.model.generate({ messages: [] })) {
          // Drain.
        }
        yield { type: "done", runId: "run-auth" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      model,
      providerPolicy: { retry: { attempts: 3, delaysMs: [] } },
    });
    try {
      await expect(collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-auth" }))).rejects.toThrow("invalid key");
      expect(calls).toBe(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("does not retry once the attempt already streamed output", async () => {
    let calls = 0;
    const model: ModelProvider = {
      id: "partial",
      async listModels() {
        return [];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: "partial" };
      },
      async *generate(): AsyncIterable<ModelEvent> {
        calls += 1;
        yield { type: "text_delta", text: "partial" };
        throw new ProviderError("timeout", "provider timed out", { status: 504 });
      },
    };
    const loop: AgentLoop = {
      id: "partial-loop",
      async *run(_input, capabilities) {
        for await (const event of capabilities.model.generate({ messages: [] })) {
          if (event.type === "text_delta") yield { type: "text_delta", text: event.text };
        }
        yield { type: "done", runId: "run-partial" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, { model, providerPolicy: { retry: { attempts: 3, delaysMs: [] } } });
    try {
      await expect(collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-partial" }))).rejects.toThrow("provider timed out");
      expect(calls).toBe(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("does not retry after a provider starts streaming tool arguments", async () => {
    let calls = 0;
    const model: ModelProvider = {
      id: "partial-tool-call",
      async listModels() {
        return [];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: "partial-tool-call" };
      },
      async *generate(): AsyncIterable<ModelEvent> {
        calls += 1;
        yield {
          type: "tool_call_delta",
          id: "call-1",
          name: "write_file",
          argumentsDelta: '{"path":"src/main.ts"',
        };
        throw new ProviderError("timeout", "provider timed out", { status: 504 });
      },
    };
    const loop: AgentLoop = {
      id: "partial-tool-call-loop",
      async *run(_input, capabilities) {
        for await (const event of capabilities.model.generate({ messages: [] })) {
          if (event.type === "tool_call_delta") {
            yield {
              type: "tool_call_progress",
              count: 1,
              tool: event.name,
              chars: event.argumentsDelta.length,
            };
          }
        }
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      model,
      providerPolicy: { retry: { attempts: 3, delaysMs: [] } },
    });
    try {
      await expect(collect(runtime.run({
        sessionId: "s1",
        message: "hi",
        runId: "run-partial-tool-call",
      }))).rejects.toThrow("provider timed out");
      expect(calls).toBe(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("checks the budget again before each retry attempt", async () => {
    let calls = 0;
    let now = 1_000;
    const realNow = Date.now;
    Date.now = () => now;
    const model: ModelProvider = {
      id: "slow-failure",
      async listModels() {
        return [];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: "slow-failure" };
      },
      async *generate(): AsyncIterable<ModelEvent> {
        calls += 1;
        now += 50;
        throw new ProviderError("rate_limit", "429", { status: 429 });
      },
    };
    const loop: AgentLoop = {
      id: "retry-budget-loop",
      async *run(_input, capabilities) {
        for await (const _event of capabilities.model.generate({ messages: [] })) {
          // Drain.
        }
        yield { type: "done", runId: "run-retry-budget" };
      },
      async cancel() {},
      async dispose() {},
    };
    try {
      const runtime = await runtimeWithLoop(loop, {
        model,
        providerPolicy: { retry: { attempts: 3, delaysMs: [] } },
      });
      try {
        const events = await collect(runtime.run({
          sessionId: "s1",
          message: "hi",
          runId: "run-retry-budget",
          budget: { deadlineMs: 50 },
        }));
        expect(calls).toBe(1);
        expect(events.at(-1)).toMatchObject({
          type: "budget_exhausted",
          reason: "deadline",
          limit: 50,
        });
      } finally {
        await runtime.dispose();
      }
    } finally {
      Date.now = realNow;
    }
  });

  it("caps attempts and honors a non-empty delay ladder", async () => {
    let calls = 0;
    const delays: number[] = [];
    const model: ModelProvider = {
      id: "always-failing",
      async listModels() { return []; },
      async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
      async *generate(): AsyncIterable<ModelEvent> {
        calls += 1;
        throw new ProviderError("network", "offline");
      },
    };
    const metered = new MeteredModelProvider(
      model,
      new UsageMeter(),
      undefined,
      { retry: { attempts: Number.MAX_VALUE, delaysMs: [7, 11] } },
      undefined,
      async (ms) => {
        delays.push(ms);
        return true;
      },
    );
    await expect(collect(metered.generate({ messages: [] }))).rejects.toThrow("offline");
    expect(calls).toBe(8);
    expect(delays).toEqual([7, 11, 11, 11, 11, 11, 11]);
  });

  it("switches models only after same-provider retries are exhausted", async () => {
    const calls: string[] = [];
    const model: ModelProvider = {
      id: "fallback-test",
      async listModels() { return []; },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: modelId.split("/")[0]! };
      },
      async *generate(request) {
        const modelId = request.model ?? "primary";
        calls.push(modelId);
        if (modelId.startsWith("primary/")) throw new ProviderError("rate_limit", "busy");
        yield { type: "text_delta", text: "recovered" };
        yield { type: "done" };
      },
    };
    const fallback: ModelFallbackPolicy = {
      enabled: () => true,
      async candidates() {
        return [{ model: "backup/model", provider: "backup" }];
      },
    };
    const metered = new MeteredModelProvider(
      model,
      new UsageMeter(),
      undefined,
      { retry: { attempts: 2, delaysMs: [] } },
      undefined,
      undefined,
      fallback,
    );

    const events = await collect(metered.generate({
      model: "primary/model",
      messages: [],
      metadata: { runId: "fallback-retry" },
    }));

    expect(calls).toEqual(["primary/model", "primary/model", "backup/model"]);
    expect(events).toContainEqual({
      type: "model_fallback",
      fromModel: "primary/model",
      toModel: "backup/model",
      provider: "backup",
      reason: "rate_limit",
    });
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("sends exhausted quota to model fallback without retrying the same account", async () => {
    const calls: string[] = [];
    const model: ModelProvider = {
      id: "quota-fallback-test",
      async listModels() { return []; },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: modelId.split("/")[0]! };
      },
      async *generate(request) {
        const modelId = request.model ?? "primary";
        calls.push(modelId);
        if (modelId.startsWith("primary/")) {
          throw new ProviderError("quota", "Account quota exhausted.", { status: 429 });
        }
        yield { type: "text_delta", text: "recovered" };
        yield { type: "done" };
      },
    };
    const fallback: ModelFallbackPolicy = {
      enabled: () => true,
      async candidates() {
        return [{ model: "backup/model", provider: "backup" }];
      },
    };
    const metered = new MeteredModelProvider(
      model,
      new UsageMeter(),
      undefined,
      { retry: { attempts: 3, delaysMs: [] } },
      undefined,
      undefined,
      fallback,
    );

    const events = await collect(metered.generate({
      model: "primary/model",
      messages: [],
      metadata: { runId: "quota-fallback" },
    }));

    expect(calls).toEqual(["primary/model", "backup/model"]);
    expect(events).toContainEqual({
      type: "model_fallback",
      fromModel: "primary/model",
      toModel: "backup/model",
      provider: "backup",
      reason: "quota",
    });
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("does not switch models after provider output has streamed", async () => {
    const calls: string[] = [];
    const model: ModelProvider = {
      id: "partial-fallback",
      async listModels() { return []; },
      async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
      async *generate(request) {
        calls.push(request.model ?? "default");
        yield { type: "text_delta", text: "partial" };
        throw new ProviderError("network", "connection reset");
      },
    };
    const fallback: ModelFallbackPolicy = {
      enabled: () => true,
      async candidates() { return [{ model: "backup/model", provider: "backup" }]; },
    };
    const metered = new MeteredModelProvider(
      model,
      new UsageMeter(),
      undefined,
      { retry: { attempts: 3, delaysMs: [] } },
      undefined,
      undefined,
      fallback,
    );

    await expect(collect(metered.generate({
      model: "primary/model",
      messages: [],
      metadata: { runId: "fallback-partial" },
    }))).rejects.toThrow("connection reset");
    expect(calls).toEqual(["primary/model"]);
  });

  it("caps fallback hops across model requests in one run", async () => {
    const calls: string[] = [];
    const model: ModelProvider = {
      id: "fallback-hop-limit",
      async listModels() { return []; },
      async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
      async *generate(request) {
        calls.push(request.model ?? "default");
        throw new ProviderError("network", "offline");
      },
    };
    const fallback: ModelFallbackPolicy = {
      enabled: () => true,
      async candidates() {
        return ["backup/one", "backup/two", "backup/three"]
          .map((modelId) => ({ model: modelId, provider: "backup" }));
      },
    };
    const metered = new MeteredModelProvider(
      model,
      new UsageMeter(),
      undefined,
      { retry: { attempts: 1, delaysMs: [] } },
      undefined,
      undefined,
      fallback,
    );

    await expect(collect(metered.generate({
      model: "primary/model",
      messages: [],
      metadata: { runId: "fallback-hops" },
    }))).rejects.toThrow("offline");

    expect(calls).toEqual(["primary/model", "backup/one", "backup/two"]);
  });

  it("does not retry invalid non-finite attempt counts", async () => {
    for (const attempts of [Number.NaN, Number.POSITIVE_INFINITY]) {
      let calls = 0;
      const model: ModelProvider = {
        id: "invalid-policy",
        async listModels() { return []; },
        async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
        async *generate(): AsyncIterable<ModelEvent> {
          calls += 1;
          throw new ProviderError("network", "offline");
        },
      };
      const metered = new MeteredModelProvider(
        model,
        new UsageMeter(),
        undefined,
        { retry: { attempts, delaysMs: [] } },
      );
      await expect(collect(metered.generate({ messages: [] }))).rejects.toThrow("offline");
      expect(calls).toBe(1);
    }
  });

  it("surfaces the original provider error when cancellation happens during retry delay", async () => {
    const controller = new AbortController();
    const providerError = new ProviderError("timeout", "original timeout");
    const model: ModelProvider = {
      id: "abort-delay",
      async listModels() { return []; },
      async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
      async *generate(): AsyncIterable<ModelEvent> { throw providerError; },
    };
    const metered = new MeteredModelProvider(
      model,
      new UsageMeter(),
      undefined,
      { retry: { attempts: 2, delaysMs: [50] } },
      undefined,
      async (ms, signal) => {
        expect(ms).toBe(50);
        expect(signal).toBe(controller.signal);
        controller.abort();
        return false;
      },
    );
    await expect(collect(metered.generate({ messages: [] }, { signal: controller.signal }))).rejects.toBe(providerError);
  });
});

/** Records every request the provider received and overflows the first `failures` calls. */
function overflowingProvider(seen: ModelRequest[], failures = Number.POSITIVE_INFINITY, text = "recovered"): ModelProvider {
  let remaining = failures;
  return {
    id: "overflowing",
    async listModels() {
      return [];
    },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: "overflowing" };
    },
    async *generate(request): AsyncIterable<ModelEvent> {
      seen.push(request);
      if (remaining > 0) {
        remaining -= 1;
        throw new ProviderError("overflow", "maximum context length exceeded");
      }
      yield { type: "text_delta", text };
      yield { type: "done" };
    },
  };
}

/** Loop that makes one model call from `messages` and forwards streamed text upward. */
function modelCallLoop(messages: readonly ConversationMessage[], signal?: AbortSignal): AgentLoop {
  return {
    id: "model-call-loop",
    async *run(_input, capabilities) {
      for await (const event of capabilities.model.generate({ messages, instructions: "be brief" }, signal === undefined ? undefined : { signal })) {
        if (event.type === "text_delta") yield { type: "text_delta", text: event.text };
      }
      yield { type: "done", runId: "run-model-call" };
    },
    async cancel() {},
    async dispose() {},
  };
}

const conversation: readonly ConversationMessage[] = [
  { role: "user", content: "one" },
  { role: "assistant", content: "two" },
];
const summary: readonly ConversationMessage[] = [{ role: "user", content: "summary" }];

describe("provider overflow policy", () => {
  it("compacts once on overflow and retries the model call with the compacted messages", async () => {
    const seen: ModelRequest[] = [];
    const requests: CompactionRequest[] = [];
    let estimates = 0;
    const compaction: CompactionPolicy = {
      shouldCompact: () => {
        estimates += 1;
        return false;
      },
      compact: async (request) => {
        requests.push(request);
        return summary;
      },
    };
    const callSignal = new AbortController().signal;
    const resolved: string[] = [];
    const sessions: SessionStore = {
      async get() {
        return undefined;
      },
      async getOrCreate(sessionId) {
        resolved.push(sessionId);
        return { id: sessionId, createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
      },
      async append(_sessionId, message) {
        return { id: "s9", createdAt: new Date(0), updatedAt: new Date(0), messages: [message] };
      },
      async setPlan(sessionId, plan) {
        return { id: sessionId, createdAt: new Date(0), updatedAt: new Date(0), messages: [], ...(plan === undefined ? {} : { plan }) };
      },
    };
    const runtime = await runtimeWithLoop(modelCallLoop(conversation, callSignal), {
      model: overflowingProvider(seen, 1),
      compaction,
      providerPolicy: { overflow: "compact" },
      sessions,
    });
    try {
      const events = await collect(runtime.run({ sessionId: "s9", message: "hi", runId: "run-overflow" }));
      expect(events.some((event) => event.type === "text_delta" && event.text === "recovered")).toBe(true);
      expect(seen.map((request) => request.messages)).toEqual([conversation, summary]);
      // The provider already proved the prompt does not fit, so the policy's estimate is not asked.
      expect(estimates).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.session.id).toBe("s9");
      expect(requests[0]?.instructions).toBe("be brief");
      expect(requests[0]?.signal).toBe(callSignal);
      expect(resolved).toEqual(["s9"]);
    } finally {
      await runtime.dispose();
    }
  });

  it("preserves the provider overflow when compaction itself throws", async () => {
    const seen: ModelRequest[] = [];
    const providerError = new ProviderError("overflow", "maximum context length exceeded");
    const model: ModelProvider = {
      ...overflowingProvider(seen, 0),
      async *generate(request): AsyncIterable<ModelEvent> {
        seen.push(request);
        throw providerError;
      },
    };
    const runtime = await runtimeWithLoop(modelCallLoop(conversation), {
      model,
      compaction: {
        shouldCompact: () => false,
        compact: async () => { throw new Error("summary model failed"); },
      },
      providerPolicy: { overflow: "compact" },
    });
    try {
      await expect(collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-compact-failed" })))
        .rejects.toBe(providerError);
      expect(seen).toHaveLength(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("does not retry after cancellation during compaction", async () => {
    const controller = new AbortController();
    const seen: ModelRequest[] = [];
    const providerError = new ProviderError("overflow", "maximum context length exceeded");
    const model: ModelProvider = {
      ...overflowingProvider(seen, 0),
      async *generate(request): AsyncIterable<ModelEvent> {
        seen.push(request);
        throw providerError;
      },
    };
    const runtime = await runtimeWithLoop(modelCallLoop(conversation, controller.signal), {
      model,
      compaction: {
        shouldCompact: () => false,
        compact: async () => {
          controller.abort();
          return summary;
        },
      },
      providerPolicy: { overflow: "compact" },
    });
    try {
      await expect(collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-compact-aborted" })))
        .rejects.toBe(providerError);
      expect(seen).toHaveLength(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("surfaces the overflow unchanged when the policy keeps the default error mode", async () => {
    const seen: ModelRequest[] = [];
    let compactions = 0;
    const runtime = await runtimeWithLoop(modelCallLoop(conversation), {
      model: overflowingProvider(seen, 1),
      compaction: {
        shouldCompact: () => true,
        compact: async () => {
          compactions += 1;
          return summary;
        },
      },
      providerPolicy: { overflow: "error" },
    });
    try {
      await expect(collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-overflow-error" }))).rejects.toThrow("maximum context length");
      expect(seen).toHaveLength(1);
      expect(compactions).toBe(0);
    } finally {
      await runtime.dispose();
    }
  });

  it("surfaces the overflow when no compaction policy is registered", async () => {
    const seen: ModelRequest[] = [];
    const runtime = await runtimeWithLoop(modelCallLoop(conversation), {
      model: overflowingProvider(seen, 1),
      providerPolicy: { overflow: "compact" },
    });
    try {
      await expect(collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-overflow-unwired" }))).rejects.toThrow("maximum context length");
      expect(seen).toHaveLength(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("does not compact twice when the retry overflows again", async () => {
    const seen: ModelRequest[] = [];
    let compactions = 0;
    const runtime = await runtimeWithLoop(modelCallLoop(conversation), {
      model: overflowingProvider(seen),
      compaction: {
        shouldCompact: () => false,
        compact: async () => {
          compactions += 1;
          return summary;
        },
      },
      // The retry ladder must not turn a repeated overflow into more attempts either.
      providerPolicy: { overflow: "compact", retry: { attempts: 3, delaysMs: [] } },
    });
    try {
      await expect(collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-overflow-twice" }))).rejects.toThrow("maximum context length");
      expect(seen).toHaveLength(2);
      expect(compactions).toBe(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("never compacts after the attempt streamed output", async () => {
    const seen: ModelRequest[] = [];
    let compactions = 0;
    const partial: ModelProvider = {
      id: "partial-overflow",
      async listModels() {
        return [];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: "partial-overflow" };
      },
      async *generate(request): AsyncIterable<ModelEvent> {
        seen.push(request);
        yield { type: "text_delta", text: "partial" };
        throw new ProviderError("overflow", "maximum context length exceeded");
      },
    };
    const runtime = await runtimeWithLoop(modelCallLoop(conversation), {
      model: partial,
      compaction: {
        shouldCompact: () => false,
        compact: async () => {
          compactions += 1;
          return summary;
        },
      },
      providerPolicy: { overflow: "compact" },
    });
    try {
      const collected: AgentEvent[] = [];
      const stream = runtime.run({ sessionId: "s1", message: "hi", runId: "run-overflow-partial" });
      await expect((async () => { for await (const event of stream) collected.push(event); })()).rejects.toThrow("maximum context length");
      expect(collected.filter((event) => event.type === "text_delta" && event.text === "partial")).toHaveLength(1);
      expect(seen).toHaveLength(1);
      expect(compactions).toBe(0);
    } finally {
      await runtime.dispose();
    }
  });

  it("skips the retry when compaction cannot shrink the request", async () => {
    const seen: ModelRequest[] = [];
    let compactions = 0;
    const runtime = await runtimeWithLoop(modelCallLoop(conversation), {
      model: overflowingProvider(seen, 1),
      compaction: {
        shouldCompact: () => false,
        compact: async (request) => {
          compactions += 1;
          return request.messages;
        },
      },
      providerPolicy: { overflow: "compact" },
    });
    try {
      await expect(collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-overflow-noop" }))).rejects.toThrow("maximum context length");
      expect(seen).toHaveLength(1);
      expect(compactions).toBe(1);
    } finally {
      await runtime.dispose();
    }
  });
});

describe("compaction policy", () => {
  it("compacts after the base context manager prepared the turn", async () => {
    const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
    const compacted: readonly ConversationMessage[] = [{ role: "user", content: "summary" }];
    let calls = 0;
    let seen: readonly ConversationMessage[] = [];
    const messages: ConversationMessage[] = [
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
    ];
    const loop: AgentLoop = {
      id: "context-loop",
      async *run(_input, capabilities) {
        const prepared = await capabilities.context.prepare({
          session,
          messages,
          instructions: "be brief",
          tools: [],
        });
        seen = prepared.messages;
        yield { type: "done", runId: "run-compact" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      compaction: {
        shouldCompact: () => {
          calls += 1;
          return true;
        },
        compact: async () => compacted,
      },
    });
    try {
      await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-compact" }));
      expect(calls).toBe(1);
      expect(seen).toEqual(compacted);
    } finally {
      await runtime.dispose();
    }
  });

  it("leaves the prepared context untouched when the policy declines", async () => {
    const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
    const messages: readonly ConversationMessage[] = [{ role: "user", content: "one" }];
    let seen: readonly ConversationMessage[] = [];
    const loop: AgentLoop = {
      id: "context-loop",
      async *run(_input, capabilities) {
        const prepared = await capabilities.context.prepare({ session, messages, instructions: "", tools: [] });
        seen = prepared.messages;
        yield { type: "done", runId: "run-no-compact" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      compaction: { shouldCompact: () => false, compact: async () => [] },
    });
    try {
      await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-no-compact" }));
      expect(seen).toEqual(messages);
    } finally {
      await runtime.dispose();
    }
  });

  it("sends the compacted messages to the model request", async () => {
    const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
    const history: readonly ConversationMessage[] = [
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
    ];
    const compacted: readonly ConversationMessage[] = [{ role: "user", content: "summary of one and two" }, history[2]!];
    let received: readonly ConversationMessage[] = [];
    const model: ModelProvider = {
      id: "recording",
      async listModels() {
        return [];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: "recording" };
      },
      async *generate(request): AsyncIterable<ModelEvent> {
        received = request.messages;
        yield { type: "done" };
      },
    };
    const loop: AgentLoop = {
      id: "compaction-request-loop",
      async *run(_input, capabilities) {
        const prepared = await capabilities.context.prepare({ session, messages: history, instructions: "be brief", tools: [] });
        for await (const event of capabilities.model.generate({ messages: prepared.messages, instructions: prepared.instructions, tools: prepared.tools })) {
          if (event.type === "done") yield { type: "done", runId: "run-compaction-request" };
        }
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      model,
      compaction: { shouldCompact: () => true, compact: async () => compacted },
    });
    try {
      await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-compaction-request" }));
      expect(received).toEqual(compacted);
      expect(received).not.toEqual(history);
    } finally {
      await runtime.dispose();
    }
  });

  it("runs compaction after the base context manager", async () => {
    const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
    const history: readonly ConversationMessage[] = [
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
    ];
    const order: string[] = [];
    let policySaw: readonly ConversationMessage[] = [];
    let loopSaw: readonly ConversationMessage[] = [];
    const base: ContextManager = {
      prepare(context) {
        order.push("base");
        return { ...context, messages: context.messages.slice(-2) };
      },
    };
    const compaction: CompactionPolicy = {
      shouldCompact: (request) => {
        order.push("shouldCompact");
        policySaw = request.messages;
        return true;
      },
      compact: async (request) => {
        order.push("compact");
        return request.messages.slice(-1);
      },
    };
    const loop: AgentLoop = {
      id: "compaction-order-loop",
      async *run(_input, capabilities) {
        const prepared = await capabilities.context.prepare({ session, messages: history, instructions: "", tools: [] });
        loopSaw = prepared.messages;
        yield { type: "done", runId: "run-compaction-order" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, { contextManager: base, compaction });
    try {
      await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-compaction-order" }));
      expect(order).toEqual(["base", "shouldCompact", "compact"]);
      expect(policySaw).toEqual(history.slice(-2));
      expect(loopSaw).toEqual(history.slice(-1));
    } finally {
      await runtime.dispose();
    }
  });

  it("forwards a signal to compaction requests", async () => {
    const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
    const runSignal = new AbortController().signal;
    const loopSignal = new AbortController().signal;
    const observed: (AbortSignal | undefined)[] = [];
    let attached = false;
    const loop: AgentLoop = {
      id: "compaction-signal-loop",
      async *run(_input, capabilities) {
        await capabilities.context.prepare({
          session,
          messages: [],
          instructions: "",
          tools: [],
          ...(attached ? { signal: loopSignal } : {}),
        });
        yield { type: "done", runId: "run-compaction-signal" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      compaction: {
        shouldCompact: (request) => {
          observed.push(request.signal);
          return false;
        },
        compact: async () => [],
      },
    });
    try {
      await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-compaction-signal-1", signal: runSignal }));
      attached = true;
      await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-compaction-signal-2", signal: runSignal }));
      expect(observed).toEqual([runSignal, loopSignal]);
    } finally {
      await runtime.dispose();
    }
  });

  it("emits live compaction_started and compaction_completed events during overflow recovery", async () => {
    const session: Session = { id: "s1", createdAt: new Date(0), updatedAt: new Date(0), messages: [] };
    const compacted: readonly ConversationMessage[] = [{ role: "user", content: "compacted" }];
    let calls = 0;
    const model: ModelProvider = {
      id: "overflow-events",
      async listModels() { return []; },
      async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: "overflow-events" }; },
      async *generate(): AsyncIterable<ModelEvent> {
        calls += 1;
        if (calls === 1) throw new Error("maximum context length exceeded");
        yield { type: "text_delta", text: "ok" };
        yield { type: "done" };
      },
    };
    const seen: ModelEvent[] = [];
    const loop: AgentLoop = {
      id: "overflow-events-loop",
      async *run(_input, capabilities) {
        for await (const event of capabilities.model.generate({
          model: "test-model",
          messages: [{ role: "user", content: "too long" }],
        })) {
          seen.push(event);
          if (event.type === "done") yield { type: "done", runId: "run-overflow-events" };
        }
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      model,
      providerPolicy: { overflow: "compact" },
      compaction: {
        shouldCompact: () => false,
        compact: async (request) => {
          request.onCompaction?.({
            type: "compaction_completed",
            compactionId: request.compactionId ?? "cmp",
            status: "completed",
            mode: "summary",
          });
          return compacted;
        },
      },
    });
    try {
      await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-overflow-events" }));
      const started = seen.find((event) => event.type === "compaction_started");
      const completed = seen.find((event) => event.type === "compaction_completed");
      expect(started).toMatchObject({
        type: "compaction_started",
        providerId: "overflow-events",
        model: "test-model",
      });
      expect(completed).toMatchObject({
        type: "compaction_completed",
        compactionId: (started as { compactionId: string }).compactionId,
        status: "completed",
        mode: "summary",
        messages: compacted,
      });
    } finally {
      await runtime.dispose();
    }
  });
});

describe("policy token population", () => {
  it("exposes registered policies on AgentCapabilities", async () => {
    const observed: Record<string, boolean> = {};
    const loop: AgentLoop = {
      id: "capability-loop",
      async *run(_input, capabilities): AsyncIterable<AgentEventPayload> {
        observed.approval = capabilities.approval !== undefined;
        observed.compaction = capabilities.compaction !== undefined;
        observed.subagents = capabilities.subagents !== undefined;
        observed.budget = capabilities.budget !== undefined;
        yield { type: "done", runId: "run-caps" };
      },
      async cancel() {},
      async dispose() {},
    };
    const runtime = await runtimeWithLoop(loop, {
      approval: { decide: () => "allow" },
      compaction: { shouldCompact: () => false, compact: async () => [] },
      subagents: { run: async () => ({ summary: "done" }) },
    });
    try {
      await collect(runtime.run({ sessionId: "s1", message: "hi", runId: "run-caps", budget: { maxTokens: 100 } }));
      expect(observed).toEqual({ approval: true, compaction: true, subagents: true, budget: true });
    } finally {
      await runtime.dispose();
    }
  });
});
