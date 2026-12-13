import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRuntime,
  type ConversationMessage,
  type ModelProvider,
} from "@vibeharness/sdk";
import { memoryDirectoryFor, readMemory } from "./memory.js";
import {
  MemoryExtractionServiceToken,
  cleanMemoryOperations,
  memoryExtraction,
  serializeMemoryTranscript,
  shouldExtractMemory,
} from "./memoryExtraction.js";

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
