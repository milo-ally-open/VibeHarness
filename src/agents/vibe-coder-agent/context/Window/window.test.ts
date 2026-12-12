import { expect, test } from "bun:test";
import {
  CompactionPolicyToken,
  CompactionUnavailableError,
  ModelProviderToken,
  createRuntime,
  definePlugin,
  type ModelProvider,
} from "@vibeharness/sdk";
import { compactionPolicy } from "./window.js";

function session() {
  const now = new Date();
  return { id: "compact-test", createdAt: now, updatedAt: now, messages: [] };
}

test("summarizes older messages through the runtime provider and keeps recent messages", async () => {
  const generationRequests: unknown[] = [];
  const provider: ModelProvider = {
    id: "compaction-test-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, contextWindow: 1_024 };
    },
    async *generate(request) {
      generationRequests.push(request);
      yield { type: "text_delta", text: "The user asked for a parser; the tests found an edge case." };
      yield { type: "usage", inputTokens: 10, outputTokens: 8 };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-test.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      {
        plugin: compactionPolicy,
        config: { maxContextTokens: 1_024, thresholdRatio: 0.5, keepRecentMessages: 2 },
      },
    ],
  });

  try {
    const policy = runtime.get(CompactionPolicyToken);
    const request = {
      session: session(),
      provider,
      model: "test-model",
      instructions: "Keep the task context.",
      tools: [],
      messages: [
        { role: "user" as const, content: "Original request." },
        { role: "assistant" as const, content: "I inspected the parser." },
        { role: "user" as const, content: "Recent failure." },
        { role: "assistant" as const, content: "The edge case is an empty input." },
      ],
    };

    expect(await policy.shouldCompact(request)).toBe(false);
    expect(await policy.shouldCompact({
      ...request,
      messages: [{ role: "user", content: "请检查这个长上下文。".repeat(1_000) }],
    })).toBe(true);
    const compacted = await policy.compact(request);
    expect(generationRequests).toHaveLength(1);
    expect(compacted).toHaveLength(3);
    expect(compacted[0]?.content).toContain("The user asked for a parser");
    expect(compacted.slice(1)).toEqual(request.messages.slice(2));
  } finally {
    await runtime.dispose();
  }
});

test("prefers provider-native compaction when the provider supports it", async () => {
  let generated = false;
  const nativeMessages = [{ role: "assistant" as const, content: "Native compact result." }];
  const provider: ModelProvider = {
    id: "native-compaction-test-model",
    async listModels() { return []; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
    async *generate() {
      generated = true;
      yield { type: "done" };
    },
    async compact() { return { messages: nativeMessages }; },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-native-test.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: {} },
    ],
  });

  try {
    const result = await runtime.get(CompactionPolicyToken).compact({
      session: session(),
      provider,
      model: "test-model",
      messages: [{ role: "user", content: "Long history." }],
    });
    expect(result).toBe(nativeMessages);
    expect(generated).toBe(false);
  } finally {
    await runtime.dispose();
  }
});

test("falls back to a model summary when native compaction is unavailable", async () => {
  let generated = false;
  const provider: ModelProvider = {
    id: "fallback-compaction-test-model",
    async listModels() { return []; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
    async compact() { throw new CompactionUnavailableError(); },
    async *generate() {
      generated = true;
      yield { type: "text_delta", text: "Fallback summary." };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-fallback-test.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: {} },
    ],
  });

  try {
    const result = await runtime.get(CompactionPolicyToken).compact({
      session: session(),
      provider,
      messages: [
        { role: "user", content: "Old user message." },
        { role: "assistant", content: "Old assistant response." },
        { role: "user", content: "Keep this request." },
      ],
    });
    expect(generated).toBe(true);
    expect(result[0]?.content).toContain("Fallback summary.");
    expect(result.at(-1)).toEqual({ role: "user", content: "Keep this request." });
  } finally {
    await runtime.dispose();
  }
});
