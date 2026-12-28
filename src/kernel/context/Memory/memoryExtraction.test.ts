import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRuntime,
  type ConversationMessage,
  type ModelProvider,
} from "@vibeharness/sdk";
import { memoryDirectoryFor, readMemory, saveMemory } from "./memory.js";
import { readMemoryActivity } from "./memoryActivity.js";
import {
  MemoryExtractionServiceToken,
  cleanMemoryOperations,
  memoryExtraction,
  serializeMemoryTranscript,
  shouldExtractMemory,
} from "./memoryExtraction.js";
import { MemorySettingsServiceToken, memorySettings } from "./memorySettings.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-memory-extraction-"));
  temporaryDirectories.push(directory);
  return directory;
}

function modelWith(response: string, onRequest?: (request: Parameters<ModelProvider["generate"]>[0]) => void): ModelProvider {
  return {
    id: "memory-extraction-test-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id };
    },
    async *generate(request) {
      onRequest?.(request);
      yield { type: "text_delta", text: response };
      yield { type: "done", stopReason: "end_turn" };
    },
  };
}

test("gates memory extraction by turn count or accumulated transcript size", () => {
  expect(shouldExtractMemory({ pendingTurns: 1, transcriptTokens: 500 })).toBe(false);
  expect(shouldExtractMemory({ pendingTurns: 2, transcriptTokens: 3_999 })).toBe(false);
  expect(shouldExtractMemory({ pendingTurns: 3, transcriptTokens: 500 })).toBe(true);
  expect(shouldExtractMemory({ pendingTurns: 1, transcriptTokens: 4_000 })).toBe(true);
});

test("serializes recent user/assistant/tool messages while skipping synthetic notices", () => {
  const messages: ConversationMessage[] = [
    { role: "system", content: "private system prompt" },
    { role: "user", content: "[memory] internal notice" },
    { role: "user", content: "Use Bun for scripts." },
    {
      role: "assistant",
      content: "Understood.",
      toolCalls: [{ id: "call-1", name: "read_file", arguments: { path: "package.json" } }],
    },
    { role: "tool", name: "read_file", toolCallId: "call-1", content: "package content" },
  ];
  const transcript = serializeMemoryTranscript(messages);
  expect(transcript).toContain("USER: Use Bun for scripts.");
  expect(transcript).toContain("ASSISTANT: Understood.");
  expect(transcript).toContain("called read_file(");
  expect(transcript).toContain("result(read_file): package content");
  expect(transcript).not.toContain("private system prompt");
  expect(transcript).not.toContain("internal notice");
});

test("cleans model operations and rejects invalid scopes, names, and empty content", () => {
  const operations = cleanMemoryOperations("```json\n" + JSON.stringify({ ops: [
    { op: "write", scope: "user", name: "build-tool", description: "Build tool", content: "Use Bun." },
    { op: "write", scope: "workspace", name: "bad-scope", content: "x" },
    { op: "delete", scope: "project", name: "../escape" },
    { op: "write", scope: "project", name: "empty", content: " " },
  ] }) + "\n```");
  expect(operations).toEqual([{
    op: "write",
    scope: "user",
    name: "build-tool",
    description: "Build tool",
    content: "Use Bun.",
  }]);
  expect(cleanMemoryOperations("not json")).toEqual([]);
});

test("extracts only after the threshold, uses no tools, and safely saves validated output", async () => {
  const workspace = await makeDirectory();
  const response = JSON.stringify({ ops: [{
    op: "write",
    scope: "project",
    name: "build-tool",
    description: "Build tool",
    content: "Use Bun for scripts.",
    type: "project",
  }] });
  let requestTools: readonly unknown[] | undefined;
  let runtime = await createRuntime({
    plugins: [{ plugin: memoryExtraction, config: { workspaceRoot: workspace, homeDirectory: workspace } }],
  });

  try {
    const service = runtime.get(MemoryExtractionServiceToken);
    const messages: ConversationMessage[] = [];
    const provider = modelWith(response, (request) => { requestTools = request.tools; });
    let notice: string | undefined;

    for (let turn = 0; turn < 3; turn += 1) {
      messages.push(
        { role: "user", content: `Durable project preference ${turn}.` },
        { role: "assistant", content: "I will retain that." },
      );
      notice = await service.afterTurn({
        sessionId: "extraction-session",
        messages: [...messages],
        provider,
      });
    }

    const record = await readMemory(memoryDirectoryFor("project", workspace), "build-tool");
    expect(notice).toContain("wrote build-tool (project)");
    expect(record?.raw).toContain("Use Bun for scripts.");
    expect(await readMemoryActivity(workspace)).toEqual([{
      at: expect.any(String),
      scope: "project",
      name: "build-tool",
      action: "written",
    }]);
    expect(requestTools).toEqual([]);
  } finally {
    await runtime.dispose();
  }
});

test("direct memory tool calls skip extraction for that transcript interval", async () => {
  const workspace = await makeDirectory();
  let runtime = await createRuntime({
    plugins: [{ plugin: memoryExtraction, config: { workspaceRoot: workspace, homeDirectory: workspace } }],
  });

  try {
    const service = runtime.get(MemoryExtractionServiceToken);
    const notice = await service.afterTurn({
      sessionId: "direct-memory-session",
      messages: [
        { role: "user", content: "Remember that I prefer Bun." },
        {
          role: "assistant",
          content: "Saved.",
          toolCalls: [{ id: "write-1", name: "memory_write", arguments: {} }],
        },
      ],
      provider: modelWith("{\"ops\":[]}"),
    });
    expect(notice).toBeUndefined();
  } finally {
    await runtime.dispose();
  }
});

test("settings gate extraction and re-enabling starts a fresh extraction interval", async () => {
  const workspace = await makeDirectory();
  let modelCalls = 0;
  const runtime = await createRuntime({
    plugins: [
      { plugin: memorySettings, config: { enabled: true, autoExtract: false } },
      { plugin: memoryExtraction, config: { workspaceRoot: workspace, homeDirectory: workspace } },
    ],
  });

  try {
    const service = runtime.get(MemoryExtractionServiceToken);
    const settings = runtime.get(MemorySettingsServiceToken);
    const provider = modelWith('{"ops":[]}', () => { modelCalls += 1; });
    const messages: ConversationMessage[] = [];
    for (let turn = 0; turn < 3; turn += 1) {
      messages.push(
        { role: "user", content: `Durable preference while extraction is off ${turn}.` },
        { role: "assistant", content: "Noted." },
      );
      await service.afterTurn({ sessionId: "settings-session", messages: [...messages], provider });
    }
    expect(modelCalls).toBe(0);

    settings.setSettings({ enabled: true, autoExtract: true });
    for (let turn = 0; turn < 3; turn += 1) {
      messages.push(
        { role: "user", content: `Durable preference after extraction was re-enabled ${turn}.` },
        { role: "assistant", content: "Noted." },
      );
      await service.afterTurn({ sessionId: "settings-session", messages: [...messages], provider });
    }
    expect(modelCalls).toBe(1);

    settings.setSettings({ enabled: false, autoExtract: true });
    for (let turn = 0; turn < 3; turn += 1) {
      messages.push(
        { role: "user", content: `Durable preference while memory is disabled ${turn}.` },
        { role: "assistant", content: "Noted." },
      );
      await service.afterTurn({ sessionId: "settings-session", messages: [...messages], provider });
    }
    expect(modelCalls).toBe(1);
  } finally {
    await runtime.dispose();
  }
});

test("disabling memory while extraction is in flight skips generated writes", async () => {
  const workspace = await makeDirectory();
  const runtime = await createRuntime({
    plugins: [
      { plugin: memorySettings, config: { enabled: true, autoExtract: true } },
      { plugin: memoryExtraction, config: { workspaceRoot: workspace, homeDirectory: workspace } },
    ],
  });
  let signalStarted: (() => void) | undefined;
  let releaseGeneration: (() => void) | undefined;
  const started = new Promise<void>((resolve) => { signalStarted = resolve; });
  const generationGate = new Promise<void>((resolve) => { releaseGeneration = resolve; });
  const provider: ModelProvider = {
    id: "memory-extraction-paused-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id };
    },
    async *generate() {
      signalStarted?.();
      await generationGate;
      yield { type: "text_delta", text: JSON.stringify({ ops: [{
        op: "write",
        scope: "project",
        name: "in-flight-fact",
        description: "Generated while extraction was in flight",
        content: "This should not be persisted after disabling memory.",
      }] }) };
      yield { type: "done", stopReason: "end_turn" };
    },
  };

  try {
    const service = runtime.get(MemoryExtractionServiceToken);
    const messages: ConversationMessage[] = [];
    for (let turn = 0; turn < 2; turn += 1) {
      messages.push(
        { role: "user", content: `Ordinary turn ${turn}.` },
        { role: "assistant", content: "Understood." },
      );
      await service.afterTurn({ sessionId: "in-flight-disable-session", messages: [...messages], provider });
    }
    messages.push(
      { role: "user", content: "Third ordinary turn." },
      { role: "assistant", content: "Understood." },
    );
    const extraction = service.afterTurn({
      sessionId: "in-flight-disable-session",
      messages: [...messages],
      provider,
    });
    await started;
    runtime.get(MemorySettingsServiceToken).setSettings({ enabled: false, autoExtract: true });
    releaseGeneration?.();
    await extraction;

    expect(await readMemory(memoryDirectoryFor("project", workspace), "in-flight-fact")).toBeNull();
    expect(await readMemoryActivity(workspace)).toEqual([]);
  } finally {
    releaseGeneration?.();
    await runtime.dispose();
  }
});

test("background extraction does not apply model-proposed deletions", async () => {
  const workspace = await makeDirectory();
  await saveMemory(memoryDirectoryFor("project", workspace), "keep-this", {
    description: "Keep this saved fact",
    content: "The user explicitly saved this fact.",
  });
  const runtime = await createRuntime({
    plugins: [{ plugin: memoryExtraction, config: { workspaceRoot: workspace, homeDirectory: workspace } }],
  });

  try {
    const service = runtime.get(MemoryExtractionServiceToken);
    const messages: ConversationMessage[] = [];
    let providerCalls = 0;
    const provider = modelWith(JSON.stringify({ ops: [
      { op: "delete", scope: "project", name: "keep-this" },
    ] }), () => { providerCalls += 1; });
    for (let turn = 0; turn < 3; turn += 1) {
      messages.push(
        { role: "user", content: `A normal conversation turn ${turn}.` },
        { role: "assistant", content: "Understood." },
      );
      await service.afterTurn({ sessionId: "no-auto-delete-session", messages: [...messages], provider });
    }
    expect(providerCalls).toBe(1);
    expect(await readMemory(memoryDirectoryFor("project", workspace), "keep-this")).not.toBeNull();
  } finally {
    await runtime.dispose();
  }
});

test("persists the extraction cursor across runtime recreation", async () => {
  const workspace = await makeDirectory();
  const storageDirectory = join(workspace, "sessions");
  const messages: ConversationMessage[] = [];
  let modelCalls = 0;
  const provider = modelWith("{\"ops\":[]}", () => { modelCalls += 1; });

  for (let turn = 0; turn < 3; turn += 1) {
    const runtime = await createRuntime({
      plugins: [{
        plugin: memoryExtraction,
        config: { workspaceRoot: workspace, homeDirectory: workspace },
      }],
    });
    try {
      const service = runtime.get(MemoryExtractionServiceToken);
      if (turn === 1) {
        const restored = await service.afterTurn({
          sessionId: "durable-cursor-session",
          messages: [...messages],
          storageDirectory,
          provider,
        });
        expect(restored).toBeUndefined();
      }
      messages.push(
        { role: "user", content: `Durable preference ${turn}.` },
        { role: "assistant", content: "Understood." },
      );
      await service.afterTurn({
        sessionId: "durable-cursor-session",
        messages: [...messages],
        storageDirectory,
        provider,
      });
    } finally {
      await runtime.dispose();
    }
  }

  expect(modelCalls).toBe(1);
});

test("resets a restored cursor when the saved conversation prefix changed", async () => {
  const workspace = await makeDirectory();
  const storageDirectory = join(workspace, "sessions");
  let modelCalls = 0;
  const provider = modelWith("{\"ops\":[]}", () => { modelCalls += 1; });
  const firstRuntime = await createRuntime({
    plugins: [{
      plugin: memoryExtraction,
      config: { workspaceRoot: workspace, homeDirectory: workspace },
    }],
  });
  try {
    await firstRuntime.get(MemoryExtractionServiceToken).afterTurn({
      sessionId: "changed-prefix-session",
      messages: [
        { role: "user", content: "Original first turn." },
        { role: "assistant", content: "Understood." },
      ],
      storageDirectory,
      provider,
    });
  } finally {
    await firstRuntime.dispose();
  }

  const secondRuntime = await createRuntime({
    plugins: [{
      plugin: memoryExtraction,
      config: { workspaceRoot: workspace, homeDirectory: workspace },
    }],
  });
  try {
    const service = secondRuntime.get(MemoryExtractionServiceToken);
    const messages: ConversationMessage[] = [
      { role: "user", content: "Replaced first turn." },
      { role: "assistant", content: "Understood." },
    ];
    for (const turn of ["second", "third", "fourth"]) {
      messages.push(
        { role: "user", content: `The ${turn} turn.` },
        { role: "assistant", content: "Understood." },
      );
      await service.afterTurn({
        sessionId: "changed-prefix-session",
        messages: [...messages],
        storageDirectory,
        provider,
      });
    }
  } finally {
    await secondRuntime.dispose();
  }

  expect(modelCalls).toBe(1);
});

test("retries truncated extraction with a larger request-scoped output budget", async () => {
  const workspace = await makeDirectory();
  const requests: Array<Parameters<ModelProvider["generate"]>[0]> = [];
  const provider: ModelProvider = {
    id: "memory-retry-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id };
    },
    async *generate(request) {
      requests.push(request);
      if (requests.length === 1) {
        yield { type: "text_delta", text: "{\"ops\":" };
        yield { type: "done", stopReason: "max_tokens" };
        return;
      }
      yield { type: "text_delta", text: JSON.stringify({ ops: [] }) };
      yield { type: "done", stopReason: "end_turn" };
    },
  };
  const runtime = await createRuntime({
    plugins: [{
      plugin: memoryExtraction,
      config: { workspaceRoot: workspace, homeDirectory: workspace },
    }],
  });
  try {
    const service = runtime.get(MemoryExtractionServiceToken);
    const messages: ConversationMessage[] = [];
    for (let turn = 0; turn < 3; turn += 1) {
      messages.push(
        { role: "user", content: `Conversation turn ${turn}.` },
        { role: "assistant", content: "Understood." },
      );
      await service.afterTurn({
        sessionId: "retry-budget-session",
        messages: [...messages],
        provider,
      });
    }
  } finally {
    await runtime.dispose();
  }

  expect(requests.map((request) => request.maxOutputTokens)).toEqual([2_500, 8_000]);
  expect(requests.every((request) => request.tools?.length === 0)).toBe(true);
  expect(requests[1]?.instructions).toContain("Do not think out loud");
});
