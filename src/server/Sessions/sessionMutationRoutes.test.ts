import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CompactionPolicyToken,
  SessionStoreToken,
  type AgentRuntime,
  type ConversationMessage,
} from "@vibeharness/sdk";
import { ModelProviderToken, type ModelProvider } from "@vibeharness/model";
import { SessionDirectoryToken } from "../../kernel/context/Sessions/sessions.js";
import {
  projectCompactedMessages,
  readCompactionSnapshot,
} from "../../kernel/context/Window/compactionState.js";
import type { ActiveRuns } from "../Runtime/module.js";
import { handleSessionMutationRoutes } from "./sessionMutationRoutes.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("manual compaction persists a local extract when the provider socket resets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-manual-compaction-"));
  temporaryDirectories.push(directory);
  const sessionId = "socket-reset-session";
  const messages: readonly ConversationMessage[] = [
    { role: "user", content: "Keep the exact deployment constraint in the handoff." },
    {
      role: "assistant",
      content: "The deployment constraint is Windows only.",
      metadata: {
        vibeharnessOpenAIResponses: {
          providerId: "old-provider",
          endpoint: "https://old.example.test/v1/responses",
          model: "old-model",
          items: [{ type: "message", id: "provider-native-item" }],
        },
      },
    },
    { role: "user", content: "Now summarize this chat." },
    { role: "assistant", content: "I will preserve recent context." },
  ];
  const session = {
    id: sessionId,
    createdAt: new Date("2026-12-16T00:00:00.000Z"),
    updatedAt: new Date("2026-12-16T00:00:01.000Z"),
    messages,
  };
  const providerError = new Error("Compaction request failed", {
    cause: new AggregateError([
      new TypeError("ECONNRESET: The socket connection was closed unexpectedly. For more information, pass 'verbose: true' in the second argument to fetch()"),
    ]),
  });
  let providerCompactionCalls = 0;
  const services = new Map<unknown, unknown>([
    [SessionStoreToken, { get: async () => session }],
    [SessionDirectoryToken, directory],
    [ModelProviderToken, {
      id: "disconnecting-provider",
      getCompactionReplayIdentity: async () => undefined,
    } as unknown as ModelProvider],
    [CompactionPolicyToken, {
      compact: async () => { providerCompactionCalls += 1; throw providerError; },
    }],
  ]);
  const runtime = {
    has: (token: unknown) => services.has(token),
    get: (token: unknown) => services.get(token),
  } as unknown as AgentRuntime;
  const activeRuns = { has: () => false } as unknown as ActiveRuns;
  const mutatingSessions = new Set<string>();
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    void handleSessionMutationRoutes({
      method: request.method,
      pathname,
      request,
      response,
      runtime,
      activeRuns,
      mutatingSessions,
    }).then((handled) => {
      if (!handled && !response.writableEnded) {
        response.writeHead(404).end();
      }
    }).catch((error: unknown) => {
      if (!response.writableEnded) {
        response.writeHead(500, { "content-type": "application/json" })
          .end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    });
  });

  await mkdir(directory, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("HTTP test server has no TCP address.");
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/sessions/${sessionId}/compact`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      compactedMessages: 3,
      durable: true,
      usedLocalFallback: true,
    });

    const snapshot = await readCompactionSnapshot(directory, sessionId);
    expect(snapshot?.messages).toHaveLength(3);
    expect(snapshot?.providerBound).toBe(false);
    expect(snapshot?.messages[0]?.content).toContain("Local extractive compression");
    expect(snapshot?.messages[0]?.content).toContain("Windows only");
    expect(snapshot?.messages.slice(1)).toEqual(messages.slice(2));
    expect(snapshot?.messages.some((message) => message.metadata !== undefined)).toBe(false);
    expect(projectCompactedMessages(
      snapshot!,
      messages,
      "another-provider",
      "another-model",
    )).toHaveLength(3);

    const localResponse = await fetch(
      `http://127.0.0.1:${address.port}/api/sessions/${sessionId}/compact?local=1`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    expect(localResponse.status).toBe(200);
    expect(await localResponse.json()).toEqual({
      success: true,
      compactedMessages: 3,
      durable: true,
      usedLocalFallback: true,
    });
    expect(providerCompactionCalls).toBe(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("session mode changes hold the mutation lock across asynchronous session reads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-mode-"));
  temporaryDirectories.push(directory);
  const sessionId = "mode-lock-session";
  const mutatingSessions = new Set<string>();
  let signalReadStarted!: () => void;
  const readStarted = new Promise<void>((resolve) => { signalReadStarted = resolve; });
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
  const session = {
    id: sessionId,
    createdAt: new Date("2026-12-16T00:00:00.000Z"),
    updatedAt: new Date("2026-12-16T00:00:01.000Z"),
    messages: [],
  };
  const services = new Map<unknown, unknown>([
    [SessionStoreToken, {
      get: async () => {
        expect(mutatingSessions.has(sessionId)).toBe(true);
        signalReadStarted();
        await readGate;
        return session;
      },
      getOrCreate: async () => session,
      append: async (_id: string, message: unknown) => {
        session.messages.push(message as never);
        return session;
      },
    }],
    [SessionDirectoryToken, directory],
  ]);
  const runtime = {
    has: (token: unknown) => services.has(token),
    get: (token: unknown) => services.get(token),
  } as unknown as AgentRuntime;
  const activeRuns = { has: () => false } as unknown as ActiveRuns;
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    void handleSessionMutationRoutes({
      method: request.method,
      pathname,
      request,
      response,
      runtime,
      activeRuns,
      mutatingSessions,
    }).then((handled) => {
      if (!handled && !response.writableEnded) response.writeHead(404).end();
    }).catch((error: unknown) => {
      if (!response.writableEnded) {
        response.writeHead(500, { "content-type": "application/json" })
          .end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    });
  });

  await mkdir(directory, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("HTTP test server has no TCP address.");
    const responsePromise = fetch(
      `http://127.0.0.1:${address.port}/api/sessions/${sessionId}/mode`,
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "goal" }) },
    );
    await readStarted;
    expect(mutatingSessions.has(sessionId)).toBe(true);
    releaseRead();
    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ mode: "goal" });
    expect(session.messages).toHaveLength(1);
    expect(session.messages[0]).toMatchObject({
      role: "developer",
      metadata: { "vibeharness.context-note": "session-mode", mode: "goal" },
    });
    expect(mutatingSessions.has(sessionId)).toBe(false);
  } finally {
    releaseRead();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
