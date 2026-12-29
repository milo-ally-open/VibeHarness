import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStoreToken } from "@vibeharness/context";
import { createRuntime } from "@vibeharness/runtime";
import {
  branchPersistentSession,
  appendPersistentSessionUsage,
  deletePersistentSession,
  createSessionUsageAnchor,
  estimatePersistentSessionContextUsage,
  recoverSessionMessages,
  readPersistentWorkflowProfile,
  readPersistentSessionTitle,
  readPersistentSessionModel,
  readPersistentSessionMode,
  readPersistentSessionGoal,
  readPersistentSessionMetadataBundle,
  readPersistentSessionTraceId,
  readPersistentSessionUsage,
  searchPersistentSessions,
  summarizePersistentSessionUsage,
  writePersistentSessionTitle,
  writePersistentSessionTitleIfMissing,
  writePersistentSessionModel,
  writePersistentSessionMode,
  writePersistentSessionGoal,
  updateActivePersistentSessionGoal,
  writePersistentSessionTraceId,
  writePersistentWorkflowProfile,
  persistentSessions,
} from "./sessions.js";
import { estimateConversationTokens } from "../Window/tokenBudget.js";
import { listWorkspaceCheckpoints } from "../Checkpoints/checkpoints.js";
import { writeCompactionSnapshot } from "../Window/compactionState.js";
import { releaseWorkspaceIndexDb, retainWorkspaceIndexDb } from "../Persistence/sqliteIndex.js";

const temporaryDirectories: string[] = [];

test("persistent sessions timestamp appended messages and preserve supplied timestamps", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-timestamps-"));
  temporaryDirectories.push(directory);
  const runtime = await createRuntime({
    plugins: [{ plugin: persistentSessions, config: { directory } }],
  });
  try {
    const store = runtime.get(SessionStoreToken);
    const first = await store.append("timestamp-session", {
      role: "user",
      content: "Current timestamp.",
    });
    const second = await store.append("timestamp-session", {
      role: "assistant",
      content: "Imported timestamp.",
      createdAt: "2026-12-14T10:00:00.000Z",
    });

    expect(Date.parse(first.messages[0]!.createdAt!)).toBeFinite();
    expect(second.messages[1]?.createdAt).toBe("2026-12-14T10:00:00.000Z");
    expect((await store.get("timestamp-session"))?.messages).toEqual(second.messages);
  } finally {
    await runtime.dispose();
  }
});

test("persists the current session plan across a store restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-plan-"));
  temporaryDirectories.push(directory);
  const config = { plugins: [{ plugin: persistentSessions, config: { directory } }] };
  const firstRuntime = await createRuntime(config);
  const plan = {
    steps: [
      { title: "Inspect the source", status: "completed" as const },
      { title: "Implement the change", status: "in_progress" as const },
    ],
    explanation: "Keep the plan attached to the session.",
  };
  try {
    const store = firstRuntime.get(SessionStoreToken);
    await store.append("plan-session", { role: "user", content: "Update this feature." });
    const updated = await store.setPlan("plan-session", plan);
    expect(updated.plan).toEqual(plan);
  } finally {
    await firstRuntime.dispose();
  }

  const secondRuntime = await createRuntime(config);
  try {
    expect((await secondRuntime.get(SessionStoreToken).get("plan-session"))?.plan).toEqual(plan);
    expect((await secondRuntime.get(SessionStoreToken).get("plan-session"))?.messages).toHaveLength(1);
  } finally {
    await secondRuntime.dispose();
  }
});

test("restores detailed plans with more than twelve steps after a store restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-large-plan-"));
  temporaryDirectories.push(directory);
  const config = { plugins: [{ plugin: persistentSessions, config: { directory } }] };
  const steps = Array.from({ length: 24 }, (_, index) => ({
    title: `Step ${index + 1}`,
    status: index === 0 ? "in_progress" as const : "pending" as const,
  }));
  const firstRuntime = await createRuntime(config);
  try {
    await firstRuntime.get(SessionStoreToken).setPlan("large-plan-session", { steps });
  } finally {
    await firstRuntime.dispose();
  }

  const secondRuntime = await createRuntime(config);
  try {
    expect((await secondRuntime.get(SessionStoreToken).get("large-plan-session"))?.plan?.steps)
      .toEqual(steps);
  } finally {
    await secondRuntime.dispose();
  }
});

test("persists session usage with provider attribution and removes it with the session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-usage-"));
  temporaryDirectories.push(directory);
  const sessionId = "usage-session";

  await Promise.all([
    appendPersistentSessionUsage(directory, sessionId, {
      source: "chat",
      inputTokens: 20,
      outputTokens: 4,
      cacheReadTokens: 8,
      contextWindow: 128_000,
      runId: "run-a",
      roundId: "run-a:1",
      providerId: "openai.responses",
      model: "openai/gpt-test",
    }),
    appendPersistentSessionUsage(directory, sessionId, {
      source: "web_search",
      inputTokens: 5,
      outputTokens: 2,
      runId: "run-a",
      roundId: "call-search",
      providerId: "openai.responses",
      model: "openai/gpt-test",
      toolName: "web_search",
      requests: 1,
    }),
    appendPersistentSessionUsage(directory, sessionId, {
      source: "compaction",
      inputTokens: 40,
      outputTokens: 12,
      runId: "run-a",
      roundId: "run-a:2:compaction",
      providerId: "openai.responses",
      model: "openai/gpt-test",
    }),
    appendPersistentSessionUsage(directory, sessionId, {
      source: "learning",
      inputTokens: 120,
      outputTokens: 28,
      runId: "run-a",
      roundId: "run-a:learning:1",
      providerId: "openai.responses",
      model: "openai/gpt-test",
    }),
  ]);

  expect(await readPersistentSessionUsage(directory, sessionId)).toEqual([
    expect.objectContaining({
      source: "chat",
      inputTokens: 20,
      cacheReadTokens: 8,
      contextWindow: 128_000,
      roundId: "run-a:1",
      model: "openai/gpt-test",
    }),
    expect.objectContaining({
      source: "web_search",
      inputTokens: 5,
      roundId: "call-search",
      toolName: "web_search",
    }),
    expect.objectContaining({
      source: "compaction",
      inputTokens: 40,
      outputTokens: 12,
      roundId: "run-a:2:compaction",
    }),
    expect.objectContaining({
      source: "learning",
      inputTokens: 120,
      outputTokens: 28,
      roundId: "run-a:learning:1",
    }),
  ]);
  expect(await summarizePersistentSessionUsage(directory, sessionId)).toMatchObject({
    calls: 4,
    latestChat: expect.objectContaining({ contextWindow: 128_000 }),
    bySource: {
      chat: { calls: 1, cacheReported: true, cacheInputTokens: 28 },
      web_search: { calls: 1, requests: 1, cacheReported: false },
      compaction: { calls: 1, inputTokens: 40, outputTokens: 12 },
      learning: { calls: 1, inputTokens: 120, outputTokens: 28 },
    },
    recent: expect.arrayContaining([
      expect.objectContaining({ contextWindow: 128_000 }),
    ]),
  });

  const sessionPath = join(directory, `${createHash("sha256").update(sessionId).digest("hex")}.json`);
  await writeFile(sessionPath, JSON.stringify({
    id: sessionId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
  }));
  expect(await deletePersistentSession(directory, sessionId)).toBe(true);
  expect(await readPersistentSessionUsage(directory, sessionId)).toEqual([]);
});

test("anchors context usage to a matching transcript prefix and adds disjoint cache buckets", () => {
  const anchoredMessages = [
    { role: "user" as const, content: "Inspect the project." },
    { role: "assistant" as const, content: "I will inspect it." },
  ];
  const appendedMessage = { role: "tool" as const, name: "read", content: "File contents." };
  const anchor = createSessionUsageAnchor(anchoredMessages);
  const latestChat = {
    timestamp: "2026-12-13T08:00:00.000Z",
    source: "chat" as const,
    inputTokens: 100,
    outputTokens: 10,
    cacheReadTokens: 20,
    cacheWriteTokens: 5,
    contextWindow: 128_000,
    ...anchor,
    runId: "run-a",
    roundId: "run-a:1",
    providerId: "openai.responses",
    model: "openai/gpt-test",
  };

  expect(estimatePersistentSessionContextUsage(
    [...anchoredMessages, appendedMessage],
    latestChat,
    latestChat.model,
  )).toEqual({
    usedTokens: 125 + estimateConversationTokens([appendedMessage]),
    source: "usage",
    contextWindow: 128_000,
    latestRequestAt: latestChat.timestamp,
  });

  expect(estimatePersistentSessionContextUsage(
    [{ role: "user", content: "Replaced history." }],
    latestChat,
    latestChat.model,
  )).toEqual({
    usedTokens: estimateConversationTokens([{ role: "user", content: "Replaced history." }]),
    source: "estimate",
    contextWindow: 128_000,
  });

  expect(estimatePersistentSessionContextUsage(
    anchoredMessages,
    latestChat,
    "openai/gpt-other",
  ).source).toBe("estimate");
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("session recovery repairs incomplete tool calls and drops orphan results", () => {
  const messages = [
    {
      role: "assistant" as const,
      content: "",
      toolCalls: [
        { id: "call-a", name: "read", arguments: {} },
        { id: "call-b", name: "exec", arguments: {} },
      ],
    },
    { role: "user" as const, content: "A later turn was already saved." },
    {
      role: "tool" as const,
      name: "exec",
      toolCallId: "call-b",
      content: "exit code 0",
    },
    {
      role: "tool" as const,
      name: "stale-tool",
      toolCallId: "missing-call",
      content: "unmatched legacy result",
    },
  ];

  const recovered = recoverSessionMessages(messages);

  expect(recovered.map((message) => message.role)).toEqual([
    "assistant",
    "tool",
    "tool",
    "user",
  ]);
  expect(recovered[1]).toMatchObject({
    toolCallId: "call-a",
    isError: true,
    content: "Tool call not executed: the app restarted before it completed.",
  });
  expect(recovered[2]).toMatchObject({ toolCallId: "call-b", content: "exit code 0" });
  expect(recovered.some((message) => message.content.includes("Recovered orphaned"))).toBe(false);
  expect(recoverSessionMessages(recovered)).toEqual(recovered);
});

test("session recovery consumes reused tool call IDs in order instead of replaying a stale failure", () => {
  const messages = [
    {
      role: "assistant" as const,
      content: "",
      toolCalls: [{ id: "call-reused", name: "calculate", arguments: { expression: "1+1" } }],
    },
    {
      role: "tool" as const,
      name: "calculate",
      toolCallId: "call-reused",
      content: "Tool call not executed: the app restarted before it completed.",
      isError: true,
    },
    { role: "user" as const, content: "Try that calculation again." },
    {
      role: "assistant" as const,
      content: "",
      toolCalls: [{ id: "call-reused", name: "calculate", arguments: { expression: "1+1" } }],
    },
    {
      role: "tool" as const,
      name: "calculate",
      toolCallId: "call-reused",
      content: "2",
    },
    { role: "assistant" as const, content: "The result is 2." },
  ];

  const recovered = recoverSessionMessages(messages);
  const toolResults = recovered.filter((message) => message.role === "tool");

  expect(toolResults).toHaveLength(2);
  expect(toolResults[0]).toMatchObject({ isError: true, content: "Tool call not executed: the app restarted before it completed." });
  expect(toolResults[1]).toMatchObject({ toolCallId: "call-reused", content: "2" });
  expect(toolResults[1]).not.toHaveProperty("isError");
  expect(recovered.at(-1)).toMatchObject({ role: "assistant", content: "The result is 2." });
  expect(recoverSessionMessages(recovered)).toEqual(recovered);
});

test("deletes only the requested persistent session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-sessions-"));
  temporaryDirectories.push(directory);
  const sessionId = "session-to-delete";
  const otherSessionId = "keep-this-session";
  const fileName = (id: string) => `${createHash("sha256").update(id).digest("hex")}.json`;
  const extractionCursorName = `${createHash("sha256").update(sessionId).digest("hex")}.memory-extraction.json`;
  const childContextName = `${createHash("sha256").update(sessionId).digest("hex")}.subagent.json`;
  const checkpointDirectory = join(
    directory,
    "checkpoints",
    createHash("sha256").update(sessionId).digest("hex"),
  );
  await writeFile(join(directory, fileName(sessionId)), "{}");
  await writeFile(join(directory, fileName(otherSessionId)), "{}");
  await writeFile(join(directory, extractionCursorName), "{}");
  await writeFile(join(directory, childContextName), "{}");
  await writeCompactionSnapshot(directory, sessionId, {
    sourceMessageCount: 1,
    sourceDigest: createHash("sha256").update("[]").digest("hex"),
    providerId: "provider-a",
    providerBound: false,
    messages: [{ role: "user", content: "Summary." }],
  });
  await mkdir(checkpointDirectory, { recursive: true });
  await writeFile(join(checkpointDirectory, "checkpoint.json"), "{}");
  await Promise.all([
    writePersistentSessionTitle(directory, sessionId, "Temporary title"),
    writePersistentWorkflowProfile(directory, sessionId, "minimal"),
    writePersistentSessionModel(directory, sessionId, "openai/gpt-6-luna"),
    writePersistentSessionTraceId(directory, sessionId, "trace-to-delete"),
  ]);

  expect(await deletePersistentSession(directory, sessionId)).toBe(true);
  expect(await deletePersistentSession(directory, sessionId)).toBe(false);
  expect(await readPersistentSessionTitle(directory, sessionId)).toBeUndefined();
  expect(await readPersistentWorkflowProfile(directory, sessionId)).toBeUndefined();
  expect(await readPersistentSessionModel(directory, sessionId)).toBeUndefined();
  expect(await readPersistentSessionTraceId(directory, sessionId)).toBe(sessionId);
  expect(await listWorkspaceCheckpoints(directory, sessionId)).toEqual([]);
  expect((await readdir(directory)).some((name) => name.endsWith(".context.compaction.json")))
    .toBe(false);
  expect((await readdir(directory)).sort()).toEqual([fileName(otherSessionId)]);
});

test("generated session titles do not overwrite a manually saved title", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-title-"));
  temporaryDirectories.push(directory);
  const sessionId = "session-title-race";

  expect(await writePersistentSessionTitleIfMissing(directory, sessionId, "Generated title"))
    .toBe(true);
  await writePersistentSessionTitle(directory, sessionId, "User title");
  expect(await writePersistentSessionTitleIfMissing(directory, sessionId, "Late generated title"))
    .toBe(false);
  expect(await readPersistentSessionTitle(directory, sessionId)).toBe("User title");
});

test("branches a persistent session into an independent history copy", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-branch-"));
  temporaryDirectories.push(directory);
  const source = {
    id: "source-session",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:01:00.000Z"),
    messages: [
      { role: "user" as const, content: "Implement a parser." },
      { role: "assistant" as const, content: "I will inspect the current format." },
    ],
  };
  await Promise.all([
    writePersistentSessionTitle(directory, source.id, "Parser implementation"),
    writePersistentWorkflowProfile(directory, source.id, "complex"),
    writePersistentSessionModel(directory, source.id, "openai/gpt-6-luna"),
  ]);

  const branch = await branchPersistentSession(directory, source);

  expect(branch.id).not.toBe(source.id);
  expect(branch.messages).toEqual(source.messages);
  expect(branch.createdAt.getTime()).toBeGreaterThan(source.createdAt.getTime());
  expect(await readPersistentSessionTitle(directory, branch.id)).toBe("Parser implementation（分支）");
  expect(await readPersistentWorkflowProfile(directory, branch.id)).toBe("complex");
  expect(await readPersistentSessionModel(directory, branch.id)).toBe("openai/gpt-6-luna");
  expect(await readPersistentSessionTraceId(directory, branch.id)).toBe(source.id);
  expect(await readdir(directory)).toHaveLength(3);
});

test("branches a session from a message boundary without copying later turns", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-branch-at-message-"));
  temporaryDirectories.push(directory);
  const source = {
    id: "source-message-branch",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:01:00.000Z"),
    messages: [
      { role: "user" as const, content: "First request." },
      { role: "assistant" as const, content: "First answer." },
      { role: "user" as const, content: "Request to edit." },
      { role: "assistant" as const, content: "Answer that must be left behind." },
    ],
  };

  const branch = await branchPersistentSession(directory, source, 2);

  expect(branch.messages).toEqual(source.messages.slice(0, 2));
  expect(source.messages).toHaveLength(4);
});

test("trace identity defaults to the session id and can be shared by child sessions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-trace-"));
  temporaryDirectories.push(directory);

  expect(await readPersistentSessionTraceId(directory, "parent-session")).toBe("parent-session");
  await writePersistentSessionTraceId(directory, "child-session", "parent-session");
  expect(await readPersistentSessionTraceId(directory, "child-session")).toBe("parent-session");
  await expect(writePersistentSessionTraceId(directory, "child-session", " "))
    .rejects.toThrow(/trace id/i);
});

test("persists a validated model choice independently for each session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-model-"));
  temporaryDirectories.push(directory);

  await writePersistentSessionModel(directory, "session-a", "  deepseek/deepseek-chat  ");
  await writePersistentSessionModel(directory, "session-b", "openai/gpt-6-luna");

  expect(await readPersistentSessionModel(directory, "session-a")).toBe("deepseek/deepseek-chat");
  expect(await readPersistentSessionModel(directory, "session-b")).toBe("openai/gpt-6-luna");
  await expect(writePersistentSessionModel(directory, "session-a", " ")).rejects.toThrow(/model id/i);
  await expect(writePersistentSessionModel(directory, "session-a", "x".repeat(301)))
    .rejects.toThrow(/model id/i);
});

test("persists a validated session mode independently from model and title metadata", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-mode-"));
  temporaryDirectories.push(directory);

  expect(await readPersistentSessionMode(directory, "session-a")).toBe("default");
  await writePersistentSessionMode(directory, "session-a", "plan");
  await writePersistentSessionMode(directory, "session-b", "goal");
  await writePersistentSessionTitle(directory, "session-a", "Plan this work");

  expect(await readPersistentSessionMode(directory, "session-a")).toBe("plan");
  expect(await readPersistentSessionMode(directory, "session-b")).toBe("goal");
  await writePersistentSessionMode(directory, "session-a", "default");
  expect(await readPersistentSessionMode(directory, "session-a")).toBe("default");
});

test("persists validated goal state with lifecycle, evidence, and progress", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-goal-"));
  temporaryDirectories.push(directory);
  const updatedAt = new Date().toISOString();
  const goal = {
    objective: "Finish the migration and verify it.",
    status: "active" as const,
    progress: "The migration is implemented.",
    evidence: ["src/migration.ts", "bun test src/migration.test.ts"],
    updatedAt,
  };

  expect(await readPersistentSessionGoal(directory, "goal-session")).toBeUndefined();
  await writePersistentSessionGoal(directory, "goal-session", goal);
  expect(await readPersistentSessionGoal(directory, "goal-session")).toEqual(goal);
  await writePersistentSessionGoal(directory, "goal-session", {
    ...goal,
    status: "paused",
    stopReason: "Waiting for user input.",
  });
  expect(await readPersistentSessionGoal(directory, "goal-session")).toMatchObject({
    status: "paused",
    stopReason: "Waiting for user input.",
  });
  await writePersistentSessionGoal(directory, "goal-session", undefined);
  expect(await readPersistentSessionGoal(directory, "goal-session")).toBeUndefined();
  await expect(writePersistentSessionGoal(directory, "goal-session", {
    ...goal,
    objective: " ",
  })).rejects.toThrow(/valid session goal/i);
});

test("queued goal updates respect user pauses and clear the session index", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-goal-queue-"));
  temporaryDirectories.push(directory);
  retainWorkspaceIndexDb(directory);
  const goal = { objective: "Verify the feature.", status: "active" as const, updatedAt: new Date().toISOString() };
  try {
    await writePersistentSessionGoal(directory, "session", goal);
    const pause = writePersistentSessionGoal(directory, "session", { ...goal, status: "paused" });
    const update = updateActivePersistentSessionGoal(directory, "session", (current) => ({
      ...current, status: "complete", evidence: ["Tests passed."],
    }));
    await pause;
    expect(await update).toMatchObject({ updated: false, goal: { status: "paused" } });
    expect((await readPersistentSessionMetadataBundle(directory, "session")).goal?.status).toBe("paused");
    await writePersistentSessionGoal(directory, "session", undefined);
    expect((await readPersistentSessionMetadataBundle(directory, "session")).goal).toBeUndefined();
    expect(await updateActivePersistentSessionGoal(directory, "session", (current) => current))
      .toMatchObject({ updated: false, goal: undefined });
  } finally {
    releaseWorkspaceIndexDb(directory);
  }
});

test("searches saved message history and returns safe excerpts with message positions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-search-"));
  temporaryDirectories.push(directory);
  const session = {
    id: "searchable-session",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:03:00.000Z"),
    messages: [
      { role: "user" as const, content: "Please improve the calculator." },
      { role: "assistant" as const, content: "I will inspect its tests." },
      { role: "tool" as const, name: "read", content: "calculator.test.ts" },
    ],
  };
  const fileName = `${createHash("sha256").update(session.id).digest("hex")}.json`;
  await writeFile(join(directory, fileName), JSON.stringify(session));
  await writePersistentSessionTitle(directory, session.id, "Calculator improvements");

  const hits = await searchPersistentSessions(directory, "CALCULATOR");

  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({
    sessionId: session.id,
    title: "Calculator improvements",
    titleMatch: true,
    totalMatches: 2,
  });
  expect(hits[0]?.snippets.find((snippet) => snippet.role === "user" && snippet.messageIndex === 0))
    .toMatchObject({
      text: "Please improve the calculator.",
      messageIndex: 0,
      role: "user",
      prefix: false,
      suffix: false,
    });
  expect(hits[0]?.snippets.find((snippet) => snippet.messageIndex === 0)?.ranges).toEqual([
    { start: 19, end: 29 },
  ]);

  const titleHits = await searchPersistentSessions(directory, "calculator improvements");
  expect(titleHits).toHaveLength(1);
  expect(titleHits[0]).toMatchObject({
    sessionId: session.id,
    titleMatch: true,
    snippets: [],
  });
});

test("merges repeated search occurrences and hydrates a bounded conversation context", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-search-context-"));
  temporaryDirectories.push(directory);
  const session = {
    id: "search-context-session",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:03:00.000Z"),
    messages: [
      { role: "user" as const, content: "First prompt." },
      { role: "assistant" as const, content: "First response." },
      { role: "user" as const, content: `Match ${"x".repeat(12)} match` },
      { role: "assistant" as const, content: "Follow-up response." },
      { role: "user" as const, content: "Last prompt." },
    ],
  };
  const fileName = `${createHash("sha256").update(session.id).digest("hex")}.json`;
  await writeFile(join(directory, fileName), JSON.stringify(session));

  const hits = await searchPersistentSessions(directory, "MATCH", { hydrate: 1 });
  const contentHit = hits[0];

  expect(contentHit).toMatchObject({
    sessionId: session.id,
    totalMatches: 2,
  });
  expect(contentHit?.snippets).toEqual([{
    text: "Match xxxxxxxxxxxx match",
    ranges: [
      { start: 0, end: 5 },
      { start: 19, end: 24 },
    ],
    prefix: false,
    suffix: false,
    messageIndex: 2,
    role: "user",
  }]);
  expect(contentHit?.context).toHaveLength(5);
  expect(contentHit?.context?.find((message) => message.matched)).toMatchObject({
    role: "user",
    messageIndex: 2,
    text: "Match xxxxxxxxxxxx match",
  });
});

test("ranks title matches before repeated message matches and caps session snippets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-search-rank-"));
  temporaryDirectories.push(directory);
  const repeatedId = "repeated-search-session";
  const titleId = "title-search-session";
  const writeSession = async (
    id: string,
    text: string,
    updatedAt: string,
    followUp?: string,
  ) => {
    const session = {
      id,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date(updatedAt),
      messages: [
        { role: "user" as const, content: text },
        ...(followUp ? [{ role: "assistant" as const, content: followUp }] : []),
      ],
    };
    const fileName = `${createHash("sha256").update(id).digest("hex")}.json`;
    await writeFile(join(directory, fileName), JSON.stringify(session));
  };
  await writeSession(
    repeatedId,
    Array.from({ length: 7 }, () => `needle${"x".repeat(180)}`).join(" "),
    "2026-01-03T00:00:00.000Z",
    "needle in the follow-up",
  );
  await writeSession(titleId, "Body has no match.", "2026-01-02T00:00:00.000Z");
  await writePersistentSessionTitle(directory, titleId, "needle title");

  const hits = await searchPersistentSessions(directory, "needle", { limit: 2 });
  expect(hits[0]?.sessionId).toBe(titleId);
  expect(hits[0]?.titleMatch).toBe(true);
  expect(hits.find((hit) => hit.sessionId === repeatedId)?.snippets).toHaveLength(3);
  expect(hits.find((hit) => hit.sessionId === repeatedId)?.totalMatches).toBe(8);
});

test("skips one corrupt session file without aborting the history search", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-search-corrupt-"));
  temporaryDirectories.push(directory);
  const validSession = {
    id: "valid-search-session",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:03:00.000Z"),
    messages: [{ role: "user" as const, content: "Findable phrase." }],
  };
  const validFile = `${createHash("sha256").update(validSession.id).digest("hex")}.json`;
  const brokenId = "broken-search-session";
  const brokenFile = `${createHash("sha256").update(brokenId).digest("hex")}.json`;
  await writeFile(join(directory, validFile), JSON.stringify(validSession));
  await writeFile(join(directory, brokenFile), "{broken");

  const hits = await searchPersistentSessions(directory, "findable");

  expect(hits).toHaveLength(1);
  expect(hits[0]?.sessionId).toBe(validSession.id);
});

test("summarizePersistentSessionUsage uses projected compacted messages and invalidates pre-compaction anchor", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-compaction-usage-"));
  temporaryDirectories.push(directory);
  const sessionId = "compacted-usage-session";
  const largeMessages = [
    { role: "user" as const, content: "Long history message. ".repeat(1_000) },
    { role: "assistant" as const, content: "Long history reply. ".repeat(1_000) },
  ];
  await appendPersistentSessionUsage(directory, sessionId, {
    source: "chat",
    inputTokens: 191_000,
    outputTokens: 500,
    runId: "pre-compaction-run",
    roundId: "pre-compaction-run:1",
    providerId: "deepseek",
    model: "deepseek/deepseek-chat",
    contextWindow: 128_000,
    ...createSessionUsageAnchor(largeMessages),
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  await writeCompactionSnapshot(directory, sessionId, {
    sourceMessageCount: largeMessages.length,
    sourceDigest: createHash("sha256").update(JSON.stringify(largeMessages)).digest("hex"),
    providerId: "deepseek",
    model: "deepseek/deepseek-chat",
    providerBound: false,
    messages: [{ role: "user", content: "Earlier conversation summary:\nShort summary." }],
  });

  const summary = await summarizePersistentSessionUsage(directory, sessionId, {
    messages: largeMessages,
    selectedModel: "deepseek/deepseek-chat",
  });
  expect(summary.contextUsage).toBeDefined();
  expect(summary.contextUsage?.source).toBe("estimate");
  expect(summary.contextUsage?.usedTokens).toBeLessThan(1_000);
  expect(summary.contextUsage?.contextWindow).toBe(128_000);

  // A subsequent chat call after compaction establishes a fresh post-compaction anchor.
  const postCompactionMessages = [
    ...largeMessages,
    { role: "user" as const, content: "Follow-up after compaction." },
    { role: "assistant" as const, content: "Post-compaction reply." },
  ];
  await new Promise((resolve) => setTimeout(resolve, 15));
  await appendPersistentSessionUsage(directory, sessionId, {
    source: "chat",
    inputTokens: 2_400,
    outputTokens: 120,
    runId: "post-compaction-run",
    roundId: "post-compaction-run:1",
    providerId: "deepseek",
    model: "deepseek/deepseek-chat",
    contextWindow: 128_000,
    ...createSessionUsageAnchor(postCompactionMessages),
  });
  const afterTurnSummary = await summarizePersistentSessionUsage(directory, sessionId, {
    messages: postCompactionMessages,
    selectedModel: "deepseek/deepseek-chat",
  });
  expect(afterTurnSummary.contextUsage).toMatchObject({
    usedTokens: 2_400,
    source: "usage",
    contextWindow: 128_000,
  });
});
