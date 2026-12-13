import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ModelProviderToken,
  SessionStoreToken,
  createContextWindow,
  createRuntime,
  createToolCatalog,
  definePlugin,
  type ModelProvider,
  type ModelRequest,
} from "@vibeharness/sdk";
import {
  persistentSessions,
  SessionDirectoryToken,
} from "../Sessions/sessions.js";
import { compactionPolicy } from "./window.js";
import { digestMessages, readCompactionSnapshot } from "./compactionState.js";
import { reactLoop } from "../../loop/ReAct/react.js";

async function createAgent(directory: string, provider: ModelProvider) {
  const modelPlugin = definePlugin({
    name: "compaction-runtime-test.model",
    version: "1",
    provides: [ModelProviderToken],
  }, (context) => {
    context.provide(ModelProviderToken, provider);
  });

  return createRuntime({
    plugins: [
      { plugin: modelPlugin },
      { plugin: persistentSessions, config: { directory } },
      {
        plugin: createContextWindow({
          name: "compaction-runtime-test.context-window",
          version: "1",
        }),
        config: { maxMessages: 10_000 },
      },
      {
        plugin: compactionPolicy,
        config: { maxContextTokens: 1_024, thresholdRatio: 0.1, keepRecentMessages: 2 },
      },
      { plugin: createToolCatalog({ name: "compaction-runtime-test.tools", version: "1" }) },
      { plugin: reactLoop, config: {} },
    ],
  });
}

async function run(runtime: Awaited<ReturnType<typeof createAgent>>, message: string, runId: string) {
  const events = [];
  for await (const event of runtime.run({ sessionId: "compaction-runtime-session", runId, message })) {
    events.push(event);
  }
  return events;
}

test("compacts through ReAct, reuses the projection after restart, and recompacts after endpoint change", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-compaction-runtime-"));
  let endpoint = "https://api.example.test/v1/responses";
  let compactCalls = 0;
  const generatedRequests: ModelRequest[] = [];
  const provider: ModelProvider = {
    id: "compaction-runtime-provider",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, contextWindow: 1_024 };
    },
    getCompactionReplayIdentity(modelId) {
      return `${this.id}\u0000${endpoint}\u0000${modelId}`;
    },
    async compact(request) {
      compactCalls += 1;
      return {
        messages: [{
          role: "assistant",
          content: "Provider compacted the earlier task.",
          metadata: {
            vibeharnessOpenAICompaction: {
              providerId: this.id,
              endpoint,
              model: request.model,
              items: [{ type: "compaction", encrypted_content: `opaque-${compactCalls}` }],
            },
          },
        }],
      };
    },
    async *generate(request) {
      generatedRequests.push(request);
      yield { type: "text_delta", text: "Turn completed." };
      yield { type: "done", stopReason: "end_turn" };
    },
  };

  try {
    const firstRuntime = await createAgent(directory, provider);
    try {
      expect(firstRuntime.get(SessionDirectoryToken)).toBe(directory);
      const sessions = firstRuntime.get(SessionStoreToken);
      await sessions.append("compaction-runtime-session", {
        role: "user",
        content: "Historical project requirements. ".repeat(800),
      });
      await sessions.append("compaction-runtime-session", {
        role: "assistant",
        content: "Historical investigation completed.",
      });

      const events = await run(firstRuntime, "Implement the current task.", "compaction-run-one");
      expect(events.some((event) => event.type === "done")).toBe(true);
      expect(compactCalls).toBe(1);
      expect(generatedRequests[0]?.messages).toContainEqual(expect.objectContaining({
        role: "assistant",
        content: "Provider compacted the earlier task.",
      }));
      expect(JSON.stringify(generatedRequests[0]?.messages)).not.toContain("Historical project requirements.");
      const savedSession = await sessions.getOrCreate("compaction-runtime-session");
      const savedSnapshot = await readCompactionSnapshot(directory, "compaction-runtime-session");
      expect(savedSnapshot).toBeDefined();
      expect(digestMessages(savedSession.messages.slice(0, savedSnapshot!.sourceMessageCount)))
        .toBe(savedSnapshot!.sourceDigest);
    } finally {
      await firstRuntime.dispose();
    }

    const restartedRuntime = await createAgent(directory, provider);
    try {
      const events = await run(restartedRuntime, "Continue after restart.", "compaction-run-two");
      expect(events.some((event) => event.type === "done")).toBe(true);
      expect(compactCalls).toBe(1);
      expect(generatedRequests[1]?.messages).toContainEqual(expect.objectContaining({
        role: "assistant",
        content: "Provider compacted the earlier task.",
      }));
      expect(generatedRequests[1]?.messages).toContainEqual(expect.objectContaining({
        role: "user",
        content: "Continue after restart.",
      }));
    } finally {
      await restartedRuntime.dispose();
    }

    endpoint = "https://other.example.test/v1/responses";
    const changedEndpointRuntime = await createAgent(directory, provider);
    try {
      const events = await run(
        changedEndpointRuntime,
        "Continue on the new endpoint.",
        "compaction-run-three",
      );
      expect(events.some((event) => event.type === "done")).toBe(true);
      expect(compactCalls).toBe(2);
      expect(generatedRequests[2]?.messages).toContainEqual(expect.objectContaining({
        role: "assistant",
        content: "Provider compacted the earlier task.",
      }));
    } finally {
      await changedEndpointRuntime.dispose();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
