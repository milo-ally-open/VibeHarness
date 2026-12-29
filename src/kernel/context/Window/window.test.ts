import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ContextManagerToken,
  CompactionPolicyToken,
  CompactionUnavailableError,
  ModelProviderToken,
  ProviderPolicyToken,
  createRuntime,
  definePlugin,
  type ModelProvider,
} from "@vibeharness/sdk";
import { compactionPolicy, contextWindow } from "./window.js";
import { WorkspaceInstructionProviderToken } from "../Instructions/module.js";
import { SessionDirectoryToken } from "../Sessions/sessions.js";
import { readCompactionHistory } from "../Turns/turnJournal.js";
import { estimateConversationTokens, estimateTextTokens } from "./tokenBudget.js";
import { digestMessages, readCompactionSnapshot, writeCompactionSnapshot } from "./compactionState.js";

test("compaction ignores superseded mode notes and preserves the current mode in snapshots", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibe-mode-compaction-"));
  const requests: unknown[] = [];
  const provider: ModelProvider = {
    id: "mode-compaction-model",
    async listModels() { return []; },
    async resolveModel(id) { return { id, displayName: id, provider: this.id, contextWindow: 1_024 }; },
    async compact(request) {
      requests.push(request);
      return { messages: [{ role: "assistant", content: "Earlier work summarized." }] };
    },
    async *generate() { yield { type: "done" }; },
  };
  const runtime = await createRuntime({ plugins: [
    { plugin: definePlugin({ name: "mode-compaction.provider", version: "1", provides: [ModelProviderToken] }, (context) => {
      context.provide(ModelProviderToken, provider);
    }) },
    { plugin: definePlugin({ name: "mode-compaction.directory", version: "1", provides: [SessionDirectoryToken] }, (context) => {
      context.provide(SessionDirectoryToken, directory);
    }) },
    { plugin: compactionPolicy, config: { maxContextTokens: 1_024, thresholdRatio: 0.5 } },
  ] });
  const old = { role: "developer" as const, content: "Old mode. ".repeat(1_000),
    metadata: { "vibeharness.context-note": "session-mode", mode: "plan" } };
  const current = { role: "developer" as const, content: "Current goal mode.",
    metadata: { "vibeharness.context-note": "session-mode", mode: "goal" } };
  const messages = [old, { role: "user" as const, content: "Implement the feature." }, current];
  const request = { session: { ...session(), messages }, messages, provider, model: "test" };
  try {
    const policy = runtime.get(CompactionPolicyToken);
    expect(await policy.shouldCompact(request)).toBe(false);
    const compacted = await policy.compact(request);
    expect((requests[0] as { messages: unknown[] }).messages).toEqual(messages.slice(1));
    expect(compacted).toEqual([{ role: "assistant", content: "Earlier work summarized." }, current]);
    const snapshot = await readCompactionSnapshot(directory, request.session.id);
    expect(snapshot).toMatchObject({ sourceMessageCount: 3, sourceDigest: digestMessages(messages), providerBound: false });
    const newer = { ...current, content: "Default mode.", metadata: { "vibeharness.context-note": "session-mode", mode: "default" } };
    const updated = [...messages, newer, { role: "user" as const, content: "Next task." }];
    const replay = await policy.compact({ ...request, session: { ...request.session, messages: updated }, messages: updated });
    expect(replay).toEqual([{ role: "assistant", content: "Earlier work summarized." }, updated[4]!, newer]);
    expect(requests).toHaveLength(1);
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

function session() {
  const now = new Date();
  return { id: "compact-test", createdAt: now, updatedAt: now, messages: [] };
}

test("uses the reference retry count and exponential reconnect delays", async () => {
  const provider: ModelProvider = {
    id: "window-retry-test-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id };
    },
    async *generate() { yield { type: "done" }; },
  };
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "window-retry-test.provider",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => {
          context.provide(ModelProviderToken, provider);
        }),
      },
      { plugin: compactionPolicy, config: {} },
    ],
  });

  try {
    expect(runtime.get(ProviderPolicyToken).retry).toEqual({
      attempts: 5,
      delaysMs: [2_000, 4_000, 8_000, 16_000],
      kinds: ["timeout", "network"],
    });
  } finally {
    await runtime.dispose();
  }
});

test("context window keeps system guidance and complete tool-call turns", async () => {
  const runtime = await createRuntime({
    plugins: [{ plugin: contextWindow, config: { maxMessages: 3 } }],
  });
  const system = { role: "system" as const, content: "Stable instructions." };
  const toolCall = {
    role: "assistant" as const,
    content: "",
    toolCalls: [{ id: "call-1", name: "read", arguments: {} }],
  };
  const toolResult = {
    role: "tool" as const,
    name: "read",
    toolCallId: "call-1",
    content: "File contents.",
  };

  try {
    const prepared = await runtime.get(ContextManagerToken).prepare({
      session: session(),
      messages: [
        system,
        { role: "user", content: "Old request." },
        toolCall,
        toolResult,
        { role: "assistant", content: "Current answer." },
      ],
      instructions: "",
      tools: [],
    });

    expect(prepared.messages).toEqual([
      system,
      toolCall,
      toolResult,
      { role: "assistant", content: "Current answer." },
    ]);
  } finally {
    await runtime.dispose();
  }
});

test("starts compaction before the configured ratio consumes output headroom", async () => {
  const provider: ModelProvider = {
    id: "window-headroom-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: modelId,
        provider: this.id,
        contextWindow: 100_000,
      };
    },
    async *generate() { yield { type: "done" }; },
  };
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "window-headroom-test.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => {
          context.provide(ModelProviderToken, provider);
        }),
      },
      { plugin: compactionPolicy, config: { thresholdRatio: 0.95 } },
    ],
  });

  try {
    const messages = [{ role: "user" as const, content: "x".repeat(340_000) }];
    const request = {
      session: { ...session(), messages },
      messages,
      provider,
      model: "large-window-model",
    };

    expect(await runtime.get(CompactionPolicyToken).shouldCompact(request)).toBe(true);
  } finally {
    await runtime.dispose();
  }
});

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

test("prewarms a summary in the background and adopts it with later session messages", async () => {
  let generationCalls = 0;
  let summaryInput = "";
  let signalSummaryStarted!: () => void;
  let releaseSummary!: () => void;
  const summaryStarted = new Promise<void>((resolve) => { signalSummaryStarted = resolve; });
  const summaryGate = new Promise<void>((resolve) => { releaseSummary = resolve; });
  const provider: ModelProvider = {
    id: "warmup-compaction-provider",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, contextWindow: 10_000 };
    },
    async *generate(request) {
      generationCalls += 1;
      summaryInput = request.messages.map((message) => message.content).join("\n");
      signalSummaryStarted();
      await summaryGate;
      yield { type: "text_delta", text: "Warmup summary of the old work." };
      yield { type: "usage", inputTokens: 700, outputTokens: 90 };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-warmup.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: { keepRecentMessages: 2 } },
    ],
  });

  try {
    const policy = runtime.get(CompactionPolicyToken);
    const originalMessages = [
      { role: "developer" as const, content: "Superseded plan instructions.",
        metadata: { "vibeharness.context-note": "session-mode", mode: "plan" } },
      { role: "user" as const, content: "Old request and requirements." },
      { role: "assistant" as const, content: "Old implementation findings." },
      { role: "user" as const, content: "Recent issue." },
      { role: "assistant" as const, content: "Recent diagnosis." },
      { role: "developer" as const, content: "Current goal instructions.",
        metadata: { "vibeharness.context-note": "session-mode", mode: "goal" } },
    ];
    const warmupRequest = {
      session: { ...session(), id: "warmup-session", messages: originalMessages },
      messages: originalMessages,
      provider,
      model: "warmup-model",
      usage: { inputTokens: 8_500, outputTokens: 100 },
    };
    const compactionUsage: Array<{ inputTokens: number; outputTokens: number }> = [];
    await policy.warmup?.({
      ...warmupRequest,
      onUsage: (usage) => {
        compactionUsage.push(usage);
      },
    });
    await summaryStarted;

    const laterMessages = [
      ...originalMessages,
      { role: "user" as const, content: "A later message." },
      { role: "developer" as const, content: "Current default instructions.",
        metadata: { "vibeharness.context-note": "session-mode", mode: "default" } },
    ];
    const compaction = policy.compact({
      session: { ...warmupRequest.session, messages: laterMessages },
      messages: laterMessages,
      provider,
      model: "warmup-model",
    });
    releaseSummary();
    const compacted = await compaction;

    expect(generationCalls).toBe(1);
    expect(summaryInput).not.toContain("Superseded plan instructions.");
    expect(compacted[0]?.content).toContain("Warmup summary");
    expect(compacted.at(-1)).toEqual(laterMessages.at(-1));
    expect(compacted.some((message) => message.content === "Current goal instructions.")).toBe(false);
    expect(compactionUsage).toEqual([expect.objectContaining({
      inputTokens: 700,
      outputTokens: 90,
    })]);
  } finally {
    releaseSummary();
    await runtime.dispose();
  }
});

test("summarizes old screenshot attachments for vision models before dropping them", async () => {
  const requests: Array<{ readonly instructions?: string; readonly messages: readonly {
    readonly content: string;
    readonly images?: readonly { readonly mimeType: string; readonly data: string }[];
  }[] }> = [];
  const provider: ModelProvider = {
    id: "vision-compaction-provider",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: modelId,
        provider: this.id,
        contextWindow: 10_000,
        vision: true,
      };
    },
    async *generate(request) {
      requests.push({
        ...(request.instructions === undefined
          ? {}
          : { instructions: request.instructions }),
        messages: request.messages,
      });
      const text = request.instructions?.includes("Summarize each old tool output")
        ? "#screenshot-call: Page shows the updated calculator layout."
        : "Earlier conversation summary.";
      yield { type: "text_delta", text };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({
        name: "window-vision-compaction.model",
        version: "1",
        provides: [ModelProviderToken],
      }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: { keepRecentMessages: 2 } },
    ],
  });

  try {
    const messages = [
      { role: "user" as const, content: "Improve the calculator page." },
      {
        role: "assistant" as const,
        content: "I will inspect the page.",
        toolCalls: [{ id: "screenshot-call", name: "browser_screenshot", arguments: {} }],
      },
      {
        role: "tool" as const,
        name: "browser_screenshot",
        toolCallId: "screenshot-call",
        content: "Screenshot captured.",
        images: [{ mimeType: "image/png", data: "aGVsbG8=" }],
      },
      { role: "user" as const, content: "Keep the latest request." },
      { role: "assistant" as const, content: "Ready." },
    ];
    const compacted = await runtime.get(CompactionPolicyToken).compact({
      session: { ...session(), messages },
      messages,
      provider,
      model: "vision-model",
    });
    const digestRequest = requests.find((request) => request.instructions
      ?.includes("Summarize each old tool output"));

    expect(digestRequest?.messages[0]?.images).toEqual([
      { mimeType: "image/png", data: "aGVsbG8=" },
    ]);
    const contextSummaryRequest = requests.find((request) => request.instructions
      && !request.instructions.includes("Summarize each old tool output"));
    expect(contextSummaryRequest?.messages[0]?.content)
      .toContain("[summarized] Page shows the updated calculator layout.");
    expect(compacted.some((message) => message.images?.length)).toBe(false);
  } finally {
    await runtime.dispose();
  }
});

test("keeps an extractive background compaction after provider failures", async () => {
  let generationCalls = 0;
  const provider: ModelProvider = {
    id: "warmup-failure-provider",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: modelId,
        provider: this.id,
        contextWindow: 10_000,
      };
    },
    async *generate() {
      generationCalls += 1;
      throw new Error("temporary provider failure");
    },
  };
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "window-warmup-failure.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => {
          context.provide(ModelProviderToken, provider);
        }),
      },
      {
        plugin: compactionPolicy,
        config: {
          warmupCooldownMs: 60_000,
          warmupFailureLimit: 2,
          keepRecentMessages: 1,
        },
      },
    ],
  });

  try {
    const policy = runtime.get(CompactionPolicyToken);
    const messages = [
      { role: "user" as const, content: "Initial request." },
      { role: "assistant" as const, content: "Initial findings." },
      { role: "user" as const, content: "Follow-up." },
    ];
    const request = {
      session: { ...session(), id: "warmup-failure-session", messages },
      messages,
      provider,
      model: "warmup-failure-model",
      usage: { inputTokens: 8_500, outputTokens: 100 },
    };

    await policy.warmup?.(request);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await policy.warmup?.(request);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await policy.warmup?.(request);

    const compacted = await policy.compact(request);
    expect(generationCalls).toBe(1);
    expect(compacted[0]?.content).toContain("[Local extractive compression.");
    expect(compacted[0]?.content).toContain("Initial findings.");
    expect(compacted.at(-1)).toEqual(messages.at(-1));
  } finally {
    await runtime.dispose();
  }
});

test("fits summary input to the model token budget and caps summary output", async () => {
  const summaryRequests: Array<{
    readonly instructions?: string;
    readonly maxOutputTokens?: number;
    readonly messages: Parameters<typeof estimateConversationTokens>[0];
  }> = [];
  const provider: ModelProvider = {
    id: "budgeted-summary-provider",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: modelId,
        provider: this.id,
        contextWindow: 16_384,
        maxOutputTokens: 512,
      };
    },
    async *generate(request) {
      summaryRequests.push(request);
      yield { type: "text_delta", text: "A compact handoff summary." };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-summary-budget.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: { maxContextTokens: 16_384, keepRecentMessages: 1 } },
    ],
  });

  try {
    const messages = [
      { role: "user" as const, content: "Original requirements. ".repeat(2_000) },
      { role: "assistant" as const, content: "Previous work. ".repeat(2_000) },
      { role: "user" as const, content: "Keep this latest request." },
    ];
    const compacted = await runtime.get(CompactionPolicyToken).compact({
      session: { ...session(), messages },
      provider,
      model: "budget-model",
      messages,
    });
    const summaryRequest = summaryRequests[0]!;

    expect(summaryRequest.maxOutputTokens).toBe(512);
    expect(estimateConversationTokens(summaryRequest.messages)
      + estimateTextTokens(summaryRequest.instructions ?? ""))
      .toBeLessThanOrEqual(16_384 - 512 - 256 + 4);
    expect(summaryRequest.messages[0]?.content).toContain("Original requirements.");
    expect(summaryRequest.messages[0]?.content).toContain("Earlier context omitted");
    expect(compacted.at(-1)).toEqual(messages.at(-1));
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

test("summarizes older tool output before native compaction while preserving conversation text", async () => {
  const generatedRequests: Array<{
    readonly instructions?: string;
    readonly messages: readonly { readonly role: string; readonly content: string }[];
  }> = [];
  let nativeMessages: readonly { readonly role: string; readonly content: string }[] = [];
  const provider: ModelProvider = {
    id: "tool-digest-compaction-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, contextWindow: 8_000 };
    },
    async *generate(request) {
      generatedRequests.push(request);
      yield { type: "text_delta", text: "#read-1: src/main.ts exports run(); command exited 0." };
      yield { type: "done" };
    },
    async compact(request) {
      nativeMessages = request.messages;
      return { messages: [{ role: "assistant", content: "Native compact result." }] };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-tool-digest-test.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: { keepRecentMessages: 2 } },
    ],
  });

  try {
    const messages = [
      { role: "user" as const, content: "Inspect the project." },
      {
        role: "assistant" as const,
        content: "I am reading the entry point.",
        toolCalls: [{ id: "read-1", name: "read", arguments: { path: "src/main.ts" } }],
      },
      { role: "tool" as const, name: "read", toolCallId: "read-1", content: "Source output. ".repeat(100) },
      { role: "user" as const, content: "Keep this request." },
      { role: "assistant" as const, content: "Keep this reply." },
    ];

    await runtime.get(CompactionPolicyToken).compact({
      session: session(),
      provider,
      model: "test-model",
      messages,
    });

    expect(generatedRequests).toHaveLength(1);
    expect(generatedRequests[0]?.instructions).toContain("Summarize each old tool output");
    expect(nativeMessages.find((message) => message.role === "assistant")?.content)
      .toBe("I am reading the entry point.");
    expect(nativeMessages.find((message) => message.role === "tool")?.content)
      .toBe("[summarized] src/main.ts exports run(); command exited 0.");
    expect(nativeMessages.slice(-2)).toEqual(messages.slice(-2));
  } finally {
    await runtime.dispose();
  }
});

test("records an aborted compaction as interrupted", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-window-interrupted-"));
  const provider: ModelProvider = {
    id: "interrupted-compaction-model",
    async listModels() { return []; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
    async *generate() { yield { type: "done" }; },
    async compact() { throw new DOMException("Compaction cancelled.", "AbortError"); },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-interrupted-test.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: definePlugin({
        name: "window-interrupted-test.directory",
        version: "1",
        provides: [SessionDirectoryToken],
      }, (context) => {
        context.provide(SessionDirectoryToken, directory);
      }) },
      { plugin: compactionPolicy, config: {} },
    ],
  });

  try {
    expect(runtime.has(SessionDirectoryToken)).toBe(true);
    await expect(runtime.get(CompactionPolicyToken).compact({
      session: { ...session(), id: "interrupted-compaction-session" },
      provider,
      model: "test-model",
      messages: [{ role: "user", content: "History to compact." }],
    })).rejects.toThrow("Compaction cancelled.");
    expect(await readCompactionHistory(directory, "interrupted-compaction-session"))
      .toMatchObject([{ status: "interrupted", providerId: provider.id }]);
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("spills old tool results before native compaction and keeps recent turns intact", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "vibeharness-window-spill-"));
  const fullOutput = Array.from({ length: 2_000 }, (_, index) => `result line ${index}`).join("\n");
  const nativeRequests: Array<{
    readonly messages: readonly {
      readonly role: string;
      readonly name?: string;
      readonly content: string;
    }[];
  }> = [];
  const provider: ModelProvider = {
    id: "native-spill-compaction-model",
    async listModels() { return []; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
    async *generate() { yield { type: "done" }; },
    async compact(request) {
      nativeRequests.push(request);
      return { messages: [{ role: "assistant", content: "Native compact result." }] };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-spill-test.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: { keepRecentMessages: 2 } },
      { plugin: definePlugin({
        name: "window-spill-test.workspace",
        version: "1",
        provides: [WorkspaceInstructionProviderToken],
      }, (context) => {
        context.provide(WorkspaceInstructionProviderToken, {
          workspaceRoot,
          load: async () => undefined,
        });
      }) },
    ],
  });

  try {
    const messages = [
      { role: "user" as const, content: "Old task." },
      {
        role: "assistant" as const,
        content: "Searching the workspace.",
        toolCalls: [{ id: "search-old", name: "search", arguments: {} }],
      },
      { role: "tool" as const, name: "search", toolCallId: "search-old", content: fullOutput },
      {
        role: "assistant" as const,
        content: "Writing the requested file.",
        toolCalls: [{ id: "write-old", name: "write", arguments: {} }],
      },
      { role: "tool" as const, name: "write", toolCallId: "write-old", content: fullOutput },
      { role: "user" as const, content: "Keep this request." },
      { role: "assistant" as const, content: "Keep this response." },
    ];
    const request = {
      session: { ...session(), id: "spill-compaction-session" },
      provider,
      messages,
    };

    await runtime.get(CompactionPolicyToken).compact(request);
    await runtime.get(CompactionPolicyToken).compact(request);

    const compactedMessages = nativeRequests[0]?.messages;
    const oldToolResult = compactedMessages?.find((message) => message.role === "tool");
    expect(oldToolResult?.content.length).toBeLessThan(1_200);
    expect(oldToolResult?.content).toContain("full output saved to .vibeharness/tool-output/");
    expect(compactedMessages?.find((message) => message.role === "tool" && message.name === "write")
      ?.content).toBe(fullOutput);
    expect(compactedMessages?.slice(-2)).toEqual(messages.slice(-2));

    const artifactDirectory = join(workspaceRoot, ".vibeharness", "tool-output");
    const artifacts = await readdir(artifactDirectory);
    expect(artifacts).toHaveLength(1);
    expect(await readFile(join(artifactDirectory, artifacts[0]!), "utf8")).toBe(fullOutput);
  } finally {
    await runtime.dispose();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("keeps spilled output locators in the summary-compaction request", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "vibeharness-window-summary-spill-"));
  const fullOutput = "older plugin result ".repeat(500);
  const summaryRequests: Array<{ readonly messages: readonly { readonly role: string; readonly content: string }[] }> = [];
  const provider: ModelProvider = {
    id: "summary-spill-compaction-model",
    async listModels() { return []; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
    async compact() { throw new CompactionUnavailableError(); },
    async *generate(request) {
      summaryRequests.push(request);
      yield { type: "text_delta", text: "Earlier plugin activity was recorded." };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-summary-spill.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: { keepRecentMessages: 2 } },
      { plugin: definePlugin({
        name: "window-summary-spill.workspace",
        version: "1",
        provides: [WorkspaceInstructionProviderToken],
      }, (context) => {
        context.provide(WorkspaceInstructionProviderToken, {
          workspaceRoot,
          load: async () => undefined,
        });
      }) },
    ],
  });

  try {
    const messages = [
      { role: "user" as const, content: "Old request." },
      { role: "assistant" as const, content: "Old plugin call." },
      { role: "tool" as const, name: "plugin-search", toolCallId: "plugin-old", content: fullOutput },
      { role: "user" as const, content: "Current request." },
      { role: "assistant" as const, content: "Current answer." },
    ];

    const compacted = await runtime.get(CompactionPolicyToken).compact({
      session: { ...session(), id: "summary-spill-session" },
      provider,
      messages,
    });

    expect(summaryRequests).toHaveLength(2);
    expect(summaryRequests.at(-1)?.messages[0]?.content)
      .toContain("full output saved to .vibeharness/tool-output/");
    expect(compacted[0]?.content).toContain("Earlier plugin activity was recorded.");
    expect(compacted.slice(-2)).toEqual(messages.slice(-2));
  } finally {
    await runtime.dispose();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("recreates a cached spill when its artifact was deleted", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "vibeharness-window-cache-"));
  const fullOutput = "cached result ".repeat(500);
  const provider: ModelProvider = {
    id: "spill-cache-compaction-model",
    async listModels() { return []; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
    async *generate() { yield { type: "done" }; },
    async compact() {
      return { messages: [{ role: "assistant", content: "Native compact result." }] };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-cache-test.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: { keepRecentMessages: 2 } },
      { plugin: definePlugin({
        name: "window-cache-test.workspace",
        version: "1",
        provides: [WorkspaceInstructionProviderToken],
      }, (context) => {
        context.provide(WorkspaceInstructionProviderToken, {
          workspaceRoot,
          load: async () => undefined,
        });
      }) },
    ],
  });

  try {
    const request = {
      session: { ...session(), id: "spill-cache-session" },
      provider,
      messages: [
        { role: "user" as const, content: "Old task." },
        {
          role: "assistant" as const,
          content: "Searching.",
          toolCalls: [{ id: "cache-call", name: "search", arguments: {} }],
        },
        { role: "tool" as const, name: "search", toolCallId: "cache-call", content: fullOutput },
        { role: "user" as const, content: "Current task." },
        { role: "assistant" as const, content: "Current response." },
      ],
    };
    const compaction = runtime.get(CompactionPolicyToken);
    await compaction.compact(request);
    const artifactDirectory = join(workspaceRoot, ".vibeharness", "tool-output");
    const [firstArtifact] = await readdir(artifactDirectory);
    await rm(join(artifactDirectory, firstArtifact!));

    await compaction.compact(request);

    const [replacementArtifact] = await readdir(artifactDirectory);
    expect(replacementArtifact).not.toBe(firstArtifact);
    expect(await readFile(join(artifactDirectory, replacementArtifact!), "utf8")).toBe(fullOutput);
  } finally {
    await runtime.dispose();
    await rm(workspaceRoot, { recursive: true, force: true });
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

test("uses a bounded local extract when native and model compaction both lose the connection", async () => {
  const provider: ModelProvider = {
    id: "disconnected-compaction-provider",
    async listModels() { return []; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
    getCompactionReplayIdentity() { throw new Error("ECONNRESET: provider connection closed"); },
    async compact() { throw new Error("ECONNRESET: socket connection was closed unexpectedly"); },
    async *generate() {
      throw new Error("ECONNRESET: socket connection was closed unexpectedly");
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "window-disconnected-test.model", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: compactionPolicy, config: { keepRecentMessages: 1 } },
    ],
  });

  try {
    const messages = [
      { role: "user" as const, content: "Original objective." },
      { role: "assistant" as const, content: "Verified findings before the connection reset." },
      { role: "user" as const, content: "Keep this latest request." },
    ];
    const compacted = await runtime.get(CompactionPolicyToken).compact({
      session: { ...session(), id: "disconnected-compaction-session", messages },
      provider,
      model: "disconnected-compaction-model",
      messages,
    });

    expect(compacted[0]?.content).toContain("[Local extractive compression.");
    expect(compacted[0]?.content).toContain("Verified findings before the connection reset.");
    expect(compacted.at(-1)).toEqual(messages.at(-1));
  } finally {
    await runtime.dispose();
  }
});

test("reloads a durable manual fallback when the in-memory projection no longer matches", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-window-manual-fallback-"));
  let nativeCompactions = 0;
  const provider: ModelProvider = {
    id: "manual-fallback-refresh-provider",
    async listModels() { return []; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: this.id }; },
    async compact() {
      nativeCompactions += 1;
      return { messages: [{ role: "assistant", content: "Initial provider summary." }] };
    },
    async *generate() { yield { type: "done" }; },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({ name: "manual-fallback-refresh.provider", version: "1", provides: [ModelProviderToken] }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: definePlugin({ name: "manual-fallback-refresh.directory", version: "1", provides: [SessionDirectoryToken] }, (context) => {
        context.provide(SessionDirectoryToken, directory);
      }) },
      { plugin: compactionPolicy, config: { thresholdRatio: 0.95, keepRecentMessages: 1 } },
    ],
  });
  const sourceMessages = [
    { role: "user" as const, content: "Original objective." },
    { role: "assistant" as const, content: "Earlier verified result." },
    { role: "user" as const, content: "Most recent request." },
  ];
  const request = {
    session: { ...session(), id: "manual-fallback-refresh-session", messages: sourceMessages },
    provider,
    model: "manual-fallback-model",
    messages: sourceMessages,
  };

  try {
    const policy = runtime.get(CompactionPolicyToken);
    expect(await policy.compact(request)).toEqual([
      { role: "assistant", content: "Initial provider summary." },
    ]);

    const changedMessages = [
      { ...sourceMessages[0]!, content: "Updated objective." },
      ...sourceMessages.slice(1),
    ];
    const changedRequest = {
      ...request,
      session: { ...request.session, messages: changedMessages },
      messages: changedMessages,
    };

    await writeCompactionSnapshot(directory, request.session.id, {
      sourceMessageCount: changedMessages.length,
      sourceDigest: digestMessages(changedMessages),
      providerId: provider.id,
      model: request.model,
      providerBound: false,
      messages: [{ role: "user", content: "[Local extractive compression.] Updated objective." }],
    });

    expect(await policy.shouldCompact(changedRequest)).toBe(true);
    expect(await policy.compact(changedRequest)).toEqual([
      { role: "user", content: "[Local extractive compression.] Updated objective." },
    ]);
    expect(nativeCompactions).toBe(1);
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("reuses a durable provider-bound projection after runtime restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-window-state-"));
  let compactCalls = 0;
  let compactEndpoint = "https://api.example.test/v1/responses";
  const provider: ModelProvider = {
    id: "window-state-provider",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, contextWindow: 1_024 };
    },
    async *generate() { yield { type: "done" }; },
    getCompactionReplayIdentity(modelId) {
      return `${this.id}\u0000${compactEndpoint}\u0000${modelId}`;
    },
    async compact() {
      compactCalls += 1;
      return { messages: [{
        role: "assistant",
        content: "Earlier conversation context was compacted by the Responses provider.",
        metadata: {
          vibeharnessOpenAICompaction: {
            model: "model-a",
            providerId: "window-state-provider",
            endpoint: compactEndpoint,
            items: [{ type: "compaction", encrypted_content: "opaque" }],
          },
        },
      }] };
    },
  };
  const sourceMessages = [
    { role: "user" as const, content: "Old task context. ".repeat(500) },
    { role: "assistant" as const, content: "Old response." },
  ];
  const plugins = [
    { plugin: definePlugin({
      name: "window-state-test.model",
      version: "1",
      provides: [ModelProviderToken],
    }, (context) => {
      context.provide(ModelProviderToken, provider);
    }) },
    { plugin: definePlugin({
      name: "window-state-test.directory",
      version: "1",
      provides: [SessionDirectoryToken],
    }, (context) => {
      context.provide(SessionDirectoryToken, directory);
    }) },
    { plugin: compactionPolicy, config: { thresholdRatio: 0.1, keepRecentMessages: 1 } },
  ];
  const request = {
    session: {
      ...session(),
      id: "durable-compaction-session",
      messages: sourceMessages,
    },
    provider,
    model: "model-a",
    messages: sourceMessages,
  };

  try {
    const firstRuntime = await createRuntime({ plugins });
    try {
      const policy = firstRuntime.get(CompactionPolicyToken);
      expect(await policy.shouldCompact(request)).toBe(true);
      expect(await policy.compact(request)).toEqual([
        expect.objectContaining({
          role: "assistant",
          content: expect.stringContaining("compacted by the Responses provider"),
        }),
      ]);
      expect(await readCompactionHistory(directory, request.session.id)).toMatchObject([
        { status: "completed", mode: "provider", providerId: "window-state-provider" },
      ]);
    } finally {
      await firstRuntime.dispose();
    }

    const nextMessages = [
      ...sourceMessages,
      { role: "user" as const, content: "Continue the task." },
    ];
    const nextRequest = {
      ...request,
      session: { ...request.session, messages: nextMessages },
      messages: nextMessages,
    };
    const secondRuntime = await createRuntime({ plugins });
    try {
      const policy = secondRuntime.get(CompactionPolicyToken);
      expect(await policy.shouldCompact(nextRequest)).toBe(true);
      expect(await policy.compact(nextRequest)).toEqual([
        expect.objectContaining({
          role: "assistant",
          content: expect.stringContaining("compacted by the Responses provider"),
        }),
        { role: "user", content: "Continue the task." },
      ]);
      expect(compactCalls).toBe(1);
    } finally {
      await secondRuntime.dispose();
    }

    compactEndpoint = "https://other.example.test/v1/responses";
    const changedProviderRuntime = await createRuntime({ plugins });
    try {
      await changedProviderRuntime.get(CompactionPolicyToken).compact(request);
      expect(compactCalls).toBe(2);
    } finally {
      await changedProviderRuntime.dispose();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("persists a completed background compaction warmup for a later runtime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-compaction-warmup-resume-"));
  const provider: ModelProvider = {
    id: "warmup-persist-provider",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, contextWindow: 10_000 };
    },
    async *generate() {
      yield { type: "text_delta", text: "Persisted background summary." };
      yield { type: "usage", inputTokens: 800, outputTokens: 80 };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "window-warmup-persist.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => { context.provide(ModelProviderToken, provider); }),
      },
      {
        plugin: definePlugin({
          name: "window-warmup-persist.directory",
          version: "1",
          provides: [SessionDirectoryToken],
        }, (context) => { context.provide(SessionDirectoryToken, directory); }),
      },
      { plugin: compactionPolicy, config: { keepRecentMessages: 1 } },
    ],
  });
  try {
    const messages = [
      { role: "user" as const, content: "Older request." },
      { role: "assistant" as const, content: "Older response." },
      { role: "user" as const, content: "Recent request." },
      { role: "assistant" as const, content: "Recent response." },
    ];
    await runtime.get(CompactionPolicyToken).warmup?.({
      session: { ...session(), id: "warmup-persist-session", messages },
      messages,
      provider,
      model: "warmup-persist-model",
      usage: { inputTokens: 8_500, outputTokens: 100 },
    });
    let snapshot = await readCompactionSnapshot(directory, "warmup-persist-session");
    for (let attempt = 0; !snapshot && attempt < 50; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      snapshot = await readCompactionSnapshot(directory, "warmup-persist-session");
    }
    expect(snapshot).toBeDefined();
    expect(snapshot?.sourceMessageCount).toBe(messages.length);
    expect(snapshot?.sourceDigest).toBe(digestMessages(messages));
    expect(snapshot?.messages[0]?.content).toContain("Persisted background summary.");
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("summary compaction strips provider metadata from recent messages so snapshots persist durably for all providers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-summary-strip-metadata-"));
  const provider: ModelProvider = {
    id: "anthropic-like-provider",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, contextWindow: 10_000 };
    },
    async *generate() {
      yield { type: "text_delta", text: "Concise summary across providers." };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "window-summary-strip.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => { context.provide(ModelProviderToken, provider); }),
      },
      {
        plugin: definePlugin({
          name: "window-summary-strip.directory",
          version: "1",
          provides: [SessionDirectoryToken],
        }, (context) => { context.provide(SessionDirectoryToken, directory); }),
      },
      { plugin: compactionPolicy, config: { thresholdRatio: 0.1, keepRecentMessages: 2 } },
    ],
  });
  try {
    const messages = [
      { role: "user" as const, content: "First requirement. ".repeat(300) },
      { role: "assistant" as const, content: "First answer.", metadata: { anthropic: { signature: "sig-1" } } },
      { role: "user" as const, content: "Recent question." },
      {
        role: "assistant" as const,
        content: "Recent answer with provider metadata.",
        metadata: { openaiResponseId: "resp_123", deepseekReasoning: "opaque" },
      },
      {
        role: "developer" as const,
        content: "Runtime context: [mode] Plan mode active.",
        metadata: { "vibeharness.context-note": "session-mode" },
      },
    ];
    const lifecycleEvents: unknown[] = [];
    const compacted = await runtime.get(CompactionPolicyToken).compact({
      session: { ...session(), id: "summary-strip-session", messages },
      messages,
      provider,
      model: "claude-sonnet-4",
      compactionId: "cmp-summary-1",
      onCompaction: (event) => { lifecycleEvents.push(event); },
    });

    expect(compacted.some((message) =>
      message.metadata !== undefined && message.metadata["vibeharness.context-note"] !== "session-mode",
    )).toBe(false);
    expect(compacted.some((message) =>
      message.metadata?.["vibeharness.context-note"] === "session-mode",
    )).toBe(true);

    const snapshot = await readCompactionSnapshot(directory, "summary-strip-session");
    expect(snapshot).toBeDefined();
    expect(snapshot?.providerBound).toBe(false);
    expect(lifecycleEvents).toEqual([
      {
        type: "compaction_started",
        compactionId: "cmp-summary-1",
        providerId: "anthropic-like-provider",
        model: "claude-sonnet-4",
      },
      {
        type: "compaction_completed",
        compactionId: "cmp-summary-1",
        status: "completed",
        mode: "summary",
        providerId: "anthropic-like-provider",
        model: "claude-sonnet-4",
      },
    ]);
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("summary compaction advances past a large earlier tool-call turn instead of returning boundary 0", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-summary-tool-boundary-"));
  let summaryCalls = 0;
  const provider: ModelProvider = {
    id: "deepseek",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, contextWindow: 64_000 };
    },
    async *generate() {
      summaryCalls += 1;
      yield { type: "text_delta", text: "Summarized earlier multi-tool turn." };
      yield { type: "done" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "window-tool-boundary.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => { context.provide(ModelProviderToken, provider); }),
      },
      {
        plugin: definePlugin({
          name: "window-tool-boundary.directory",
          version: "1",
          provides: [SessionDirectoryToken],
        }, (context) => { context.provide(SessionDirectoryToken, directory); }),
      },
      { plugin: compactionPolicy, config: { keepRecentMessages: 12 } },
    ],
  });
  try {
    const toolCalls = Array.from({ length: 16 }, (_, index) => ({
      id: `call-${index}`,
      name: "read",
      arguments: { path: `file-${index}.ts` },
    }));
    const messages = [
      { role: "user" as const, content: "Inspect the codebase." },
      { role: "assistant" as const, content: "", toolCalls },
      ...toolCalls.map((call) => ({
        role: "tool" as const,
        name: "read",
        toolCallId: call.id,
        content: `Contents of ${call.id}`,
      })),
      { role: "user" as const, content: "Now summarize what you found." },
      { role: "assistant" as const, content: "Here is my reply." },
    ];
    expect(messages).toHaveLength(20);

    const compacted = await runtime.get(CompactionPolicyToken).compact({
      session: { ...session(), id: "tool-boundary-session", messages },
      messages,
      provider,
      model: "deepseek-chat",
    });

    expect(summaryCalls).toBe(1);
    expect(compacted.length).toBeLessThan(messages.length);
    expect(compacted[0]?.content).toContain("Summarized earlier multi-tool turn.");
    const snapshot = await readCompactionSnapshot(directory, "tool-boundary-session");
    expect(snapshot?.providerBound).toBe(false);
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
