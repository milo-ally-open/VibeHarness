import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "../server.js";
import {
  appendPersistentSessionUsage,
  createSessionUsageAnchor,
  writePersistentSessionModel,
} from "../../kernel/context/Sessions/sessions.js";
import {
  digestMessages,
  writeCompactionSnapshot,
} from "../../kernel/context/Window/compactionState.js";
import { estimateConversationTokens } from "../../kernel/context/Window/tokenBudget.js";
import {
  appendApprovalRequested,
  appendApprovalResolved,
  appendCompactionStarted,
  appendTurnStarted,
  appendQueuedPrompt,
} from "../../kernel/context/Turns/turnJournal.js";
import { readPartialResponse, writePartialResponse } from "../../kernel/context/Turns/partialResponse.js";
import { finishChildRun, startChildRun, writeChildContext } from "../../kernel/subagents/Contexts/childContextStore.js";

const temporaryDirectories: string[] = [];
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "VIBEHARNESS_CREDENTIALS_KEY",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(
  environmentKeys.map((key) => [key, process.env[key]]),
);

// Replace the active JSONL file directly. Writing a legacy JSON file alongside
// it makes fixture selection depend on filesystem timestamp resolution.
async function writeSessionFixture(directory: string, session: {
  id: string; createdAt: string; updatedAt: string; messages: readonly unknown[];
}): Promise<void> {
  const key = createHash("sha256").update(session.id).digest("hex");
  const { messages, ...header } = session;
  const lines = [JSON.stringify({ type: "session", ...header }),
    ...messages.map((message) => JSON.stringify({ type: "message", message }))];
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, `${key}.jsonl`), `${lines.join("\n")}\n`);
}

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("session routes delete the active chat without creating a replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-session-api-"));
  temporaryDirectories.push(root);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = join(root, "workspace");
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(process.env.VIBEHARNESS_WORKSPACE_ROOT, { recursive: true });

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };
    const switchedMode = await fetch(`${baseUrl}/api/sessions/${session.id}/mode`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "plan" }),
    });
    expect(switchedMode.status).toBe(200);
    expect(await switchedMode.json()).toEqual({ mode: "plan" });
    const visibleSession = await fetch(`${baseUrl}/api/sessions/${session.id}`)
      .then((response) => response.json()) as {
        session: { id: string; mode: string; messages: Array<{ content: string }> };
      };
    expect(visibleSession).toMatchObject({ session: { id: session.id, mode: "plan" } });
    expect(visibleSession.session.messages.some((message) =>
      message.content.includes("Runtime context: [mode]"),
    )).toBe(false);
    const switchedLearnMode = await fetch(`${baseUrl}/api/sessions/${session.id}/mode`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "learn" }),
    });
    expect(switchedLearnMode.status).toBe(200);
    expect(await switchedLearnMode.json()).toEqual({ mode: "learn" });
    expect(await fetch(`${baseUrl}/api/sessions/${session.id}`).then((response) => response.json()))
      .toMatchObject({ session: { id: session.id, mode: "learn" } });
    const goalCreated = await fetch(`${baseUrl}/api/sessions/${session.id}/goal`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set", objective: "Implement and verify the feature." }),
    });
    expect(goalCreated.status).toBe(200);
    expect(await goalCreated.json()).toMatchObject({
      goal: {
        objective: "Implement and verify the feature.",
        status: "active",
      },
    });
    const goalSession = await fetch(`${baseUrl}/api/sessions/${session.id}`)
      .then((response) => response.json()) as {
        session: { mode: string; goal?: { objective: string; status: string } };
      };
    expect(goalSession.session).toMatchObject({
      mode: "goal",
      goal: { objective: "Implement and verify the feature.", status: "active" },
    });
    const pausedGoal = await fetch(`${baseUrl}/api/sessions/${session.id}/goal`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "pause" }),
    });
    expect(await pausedGoal.json()).toMatchObject({ goal: { status: "paused" } });
    const resumedGoal = await fetch(`${baseUrl}/api/sessions/${session.id}/goal`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "resume" }),
    });
    expect(await resumedGoal.json()).toMatchObject({ goal: { status: "active" } });
    const clearedGoal = await fetch(`${baseUrl}/api/sessions/${session.id}/goal`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "clear" }),
    });
    expect(await clearedGoal.json()).toEqual({});
    const clearedGoalSession = await fetch(`${baseUrl}/api/sessions/${session.id}`)
      .then((response) => response.json()) as { session: { mode: string; goal?: unknown } };
    expect(clearedGoalSession.session).toMatchObject({ mode: "default" });
    expect(clearedGoalSession.session.goal).toBeUndefined();
    const pendingAsks = await fetch(
      `${baseUrl}/api/ask-user/pending?sessionId=${encodeURIComponent(session.id)}`,
    );
    expect(pendingAsks.status).toBe(200);
    expect(await pendingAsks.json()).toEqual({ asks: [] });
    const malformedAskAnswer = await fetch(`${baseUrl}/api/ask-user/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ callId: "", answers: [] }),
    });
    expect(malformedAskAnswer.status).toBe(400);
    const unknownAskAnswer = await fetch(`${baseUrl}/api/ask-user/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ callId: "missing-ask", answers: ["A"] }),
    });
    expect(unknownAskAnswer.status).toBe(404);
    const listedCreatedSession = await fetch(`${baseUrl}/api/sessions`);
    expect(listedCreatedSession.status).toBe(200);
    expect(await listedCreatedSession.json()).toMatchObject({
      sessions: [expect.objectContaining({ id: session.id })],
    });
    const steerWithoutActiveRun = await fetch(
      `${baseUrl}/api/sessions/${session.id}/steer`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Add a follow-up." }),
      },
    );
    expect(steerWithoutActiveRun.status).toBe(409);
    const continueUnscopedSession = await fetch(
      `${baseUrl}/api/sessions/${session.id}/subagent-continue`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Continue this child.", sessionMode: "plan" }),
      },
    );
    expect(continueUnscopedSession.status).toBe(409);
    expect(await continueUnscopedSession.json()).toMatchObject({
      error: expect.stringContaining("role context is unavailable"),
    });
    expect(await fetch(`${baseUrl}/api/sessions/${session.id}`)
      .then((response) => response.json()))
      .toMatchObject({ session: { id: session.id, mode: "plan" } });
    const ordinaryRunOnUnknownChild = await fetch(
      `${baseUrl}/api/sessions/subagent-unknown/run`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Do something unrestricted." }),
      },
    );
    expect(ordinaryRunOnUnknownChild.status).toBe(409);
    expect(await ordinaryRunOnUnknownChild.json()).toMatchObject({
      error: expect.stringContaining("role context is unavailable"),
    });
    const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT!);
    const workspaceIdentity = process.platform === "win32"
      ? workspace.toLocaleLowerCase()
      : workspace;
    const workspaceKey = createHash("sha256")
      .update(workspaceIdentity)
      .digest("hex")
      .slice(0, 24);
    const sessionDirectory = join(
      process.env.XDG_DATA_HOME!,
      "VibeHarness",
      "workspaces",
      workspaceKey,
      "sessions",
    );
    await writeSessionFixture(sessionDirectory, {
      id: session.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [{ role: "user", content: "Please improve calculator behavior." }],
    });
    const exportResponse = await fetch(`${baseUrl}/api/sessions/${session.id}/export`);
    expect(exportResponse.status).toBe(200);
    expect(await exportResponse.json()).toMatchObject({
      content: expect.stringContaining("Please improve calculator behavior."),
    });
    const searchResponse = await fetch(
      `${baseUrl}/api/sessions/search?q=${encodeURIComponent("calculator behavior")}`,
    );
    expect(searchResponse.status).toBe(200);
    expect(await searchResponse.json()).toMatchObject({
      hits: [expect.objectContaining({ sessionId: session.id })],
    });
    const initialMessages = [{
      role: "user" as const,
      content: "Please improve calculator behavior.",
    }];
    const usageAnchor = createSessionUsageAnchor(initialMessages);
    await writePersistentSessionModel(sessionDirectory, session.id, "openai/gpt-6-luna");
    await appendPersistentSessionUsage(sessionDirectory, session.id, {
      source: "chat",
      inputTokens: 120,
      outputTokens: 24,
      cacheReadTokens: 80,
      contextWindow: 128_000,
      ...usageAnchor,
      runId: "interrupted-run",
      roundId: "interrupted-run:1",
      providerId: "openai.responses",
      model: "openai/gpt-6-luna",
    });
    await appendPersistentSessionUsage(sessionDirectory, session.id, {
      source: "web_search",
      inputTokens: 12,
      outputTokens: 3,
      runId: "interrupted-run",
      roundId: "search-call",
      providerId: "openai.responses",
      model: "openai/gpt-6-luna",
      toolName: "web_search",
      requests: 1,
    });
    await appendTurnStarted(sessionDirectory, session.id, {
      runId: "interrupted-run",
      model: "openai/gpt-6-luna",
    });
    await appendApprovalRequested(sessionDirectory, session.id, {
      runId: "interrupted-run",
      approvalId: "approval-allowed",
      tool: "write",
    });
    await appendApprovalResolved(sessionDirectory, session.id, {
      runId: "interrupted-run",
      approvalId: "approval-allowed",
      approved: true,
      reason: "user",
    });
    await appendApprovalRequested(sessionDirectory, session.id, {
      runId: "interrupted-run",
      approvalId: "approval-pending",
      tool: "exec",
    });
    await appendQueuedPrompt(sessionDirectory, session.id, {
      id: "queued-after-restart",
      text: "Continue from the saved checkpoint.",
    });
    await appendCompactionStarted(sessionDirectory, session.id, {
      id: "compaction-after-restart",
      providerId: "openai-chatgpt-plan",
      model: "openai/gpt-6-luna",
    });
    await writePartialResponse(sessionDirectory, session.id, {
      runId: "interrupted-run",
      iteration: 2,
      content: "The provider stopped halfway through this answer.",
    });

    const recovered = await fetch(`${baseUrl}/api/sessions/${session.id}`);
    const recoveredBody = await recovered.json() as {
      session: {
        messages: Array<{ role: string; content: string; createdAt?: string }>;
        turns: unknown[];
        usage: {
          latestChat: Record<string, unknown>;
          recent: Array<Record<string, unknown>>;
        };
      };
    };
    expect(recoveredBody).toMatchObject({
      session: {
        traceId: session.id,
        usage: {
          inputTokens: 132,
          outputTokens: 27,
          cacheReadTokens: 80,
          cacheReported: true,
          calls: 2,
          bySource: {
            chat: { calls: 1, inputTokens: 120, outputTokens: 24, cacheReadTokens: 80 },
            web_search: { calls: 1, inputTokens: 12, outputTokens: 3, requests: 1 },
          },
          recent: [
            expect.objectContaining({ source: "web_search", roundId: "search-call" }),
            expect.objectContaining({ source: "chat", roundId: "interrupted-run:1" }),
          ],
          contextUsage: {
            usedTokens: 200 + estimateConversationTokens([{
              role: "assistant",
              content: "The provider stopped halfway through this answer.",
            }]),
            source: "usage",
            contextWindow: 128_000,
            latestRequestAt: expect.any(String),
          },
        },
        queuedPrompts: [{
          id: "queued-after-restart",
          text: "Continue from the saved checkpoint.",
        }],
        compactions: [{
          id: "compaction-after-restart",
          status: "interrupted",
          providerId: "openai-chatgpt-plan",
        }],
      },
    });
    expect(recoveredBody.session.turns).toHaveLength(2);
    expect(recoveredBody.session.usage.latestChat).not.toHaveProperty("messagePrefixHash");
    expect(recoveredBody.session.usage.recent[0]).not.toHaveProperty("messagePrefixHash");
    expect(recoveredBody.session.turns[0]).toMatchObject({
      status: "error",
      error: expect.stringContaining("role context is unavailable"),
    });
    expect(recoveredBody.session.turns[1]).toMatchObject({
      runId: "interrupted-run",
      model: "openai/gpt-6-luna",
      approvals: [
        expect.objectContaining({ approvalId: "approval-allowed", approved: true }),
        expect.objectContaining({
          approvalId: "approval-pending",
          approved: false,
          reason: "interrupted",
        }),
      ],
      status: "interrupted",
      recovered: true,
    });
    expect(recoveredBody.session.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "The provider stopped halfway through this answer.",
    });
    expect(Date.parse(recoveredBody.session.messages.at(-1)?.createdAt ?? "")).toBeFinite();
    expect(await readPartialResponse(sessionDirectory, session.id)).toBeUndefined();
    await writePartialResponse(sessionDirectory, session.id, {
      runId: "interrupted-run",
      iteration: 2,
      content: "The provider stopped halfway through this answer.",
    });
    const reopened = await fetch(`${baseUrl}/api/sessions/${session.id}`);
    const reopenedBody = await reopened.json() as {
      session: { messages: Array<{ role: string; content: string }> };
    };
    expect(reopenedBody.session.messages.filter((message) =>
      message.role === "assistant"
      && message.content === "The provider stopped halfway through this answer.")).toHaveLength(1);
    expect(await readPartialResponse(sessionDirectory, session.id)).toBeUndefined();

    const discardedQueuedPrompt = await fetch(
      `${baseUrl}/api/sessions/${session.id}/queued-prompts/queued-after-restart`,
      { method: "DELETE" },
    );
    expect(discardedQueuedPrompt.status).toBe(200);
    const afterDiscard = await fetch(`${baseUrl}/api/sessions/${session.id}`);
    expect(await afterDiscard.json()).toMatchObject({ session: { queuedPrompts: [] } });

    const renamed = await fetch(`${baseUrl}/api/sessions/${session.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Parser implementation" }),
    });
    expect(renamed.status).toBe(200);
    const listed = await fetch(`${baseUrl}/api/sessions`);
    expect(listed.status).toBe(200);
    const listResult = await listed.json() as {
      sessions: Array<{ id: string; title?: string }>;
    };
    expect(listResult.sessions).toEqual([
      expect.objectContaining({
        id: session.id,
        title: "Parser implementation",
        preview: "Please improve calculator behavior.",
      }),
    ]);
    expect(listResult.sessions[0]).not.toHaveProperty("messages");

    const savedModel = await fetch(`${baseUrl}/api/sessions/${session.id}/model`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "openai/gpt-6-luna" }),
    });
    expect(savedModel.status).toBe(200);
    expect(await savedModel.json()).toMatchObject({
      model: "openai/gpt-6-luna",
      usage: { contextUsage: { source: "usage", contextWindow: 128_000 } },
    });
    const switchedModel = await fetch(`${baseUrl}/api/sessions/${session.id}/model`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "anthropic/claude-sonnet-5-5" }),
    });
    expect(switchedModel.status).toBe(200);
    const switchedBody = await switchedModel.json() as { usage: { contextUsage: Record<string, unknown> } };
    expect(switchedBody.usage.contextUsage.source).toBe("estimate");
    expect(switchedBody.usage.contextUsage).not.toHaveProperty("contextWindow");
    expect(switchedBody.usage.contextUsage).not.toHaveProperty("breakdown");
    await fetch(`${baseUrl}/api/sessions/${session.id}/model`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "openai/gpt-6-luna" }),
    });
    const invalidModel = await fetch(`${baseUrl}/api/sessions/${session.id}/model`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: " " }),
    });
    expect(invalidModel.status).toBe(400);
    const loadedSession = await fetch(`${baseUrl}/api/sessions/${session.id}`);
    expect(await loadedSession.json()).toMatchObject({
      session: { id: session.id, model: "openai/gpt-6-luna" },
    });

    const search = await fetch(`${baseUrl}/api/sessions/search?q=calculator`);
    expect(search.status).toBe(200);
    const searchResult = await search.json() as {
      hits: Array<{
        sessionId: string;
        title: string;
        titleMatch: boolean;
        snippets: Array<{
          messageIndex: number;
          ranges: Array<{ start: number; end: number }>;
        }>;
        totalMatches: number;
      }>;
    };
    expect(searchResult.hits).toEqual([
      expect.objectContaining({
        sessionId: session.id,
        title: "Parser implementation",
        titleMatch: false,
        snippets: [expect.objectContaining({
          messageIndex: 0,
          ranges: [{ start: 15, end: 25 }],
        })],
        totalMatches: 1,
      }),
    ]);

    const exported = await fetch(`${baseUrl}/api/sessions/${session.id}/export`);
    expect(exported.status).toBe(200);
    const exportResult = await exported.json() as { filename: string; content: string };
    expect(exportResult.filename).toBe("Parser implementation.md");
    expect(exportResult.content).toContain("# Parser implementation");
    expect(exportResult.content).toContain("Please improve calculator behavior.");

    const invalidBranch = await fetch(`${baseUrl}/api/sessions/${session.id}/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messageCount: 999 }),
    });
    expect(invalidBranch.status).toBe(400);

    const editedBranch = await fetch(`${baseUrl}/api/sessions/${session.id}/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messageCount: 1 }),
    });
    expect(editedBranch.status).toBe(201);
    const editedBranchResult = await editedBranch.json() as {
      session: { id: string; messages: Array<{ role: string; content: string }> };
    };
    expect(editedBranchResult.session.messages).toEqual([
      { role: "user", content: "Please improve calculator behavior." },
    ]);

    const branched = await fetch(`${baseUrl}/api/sessions/${session.id}/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(branched.status).toBe(201);
    const branch = await branched.json() as {
      session: {
        id: string;
        messages: Array<{ role: string; content: string }>;
        title?: string;
        model?: string;
        traceId?: string;
      };
    };
    expect(branch.session.id).not.toBe(session.id);
    expect(branch.session.messages).toMatchObject([
      { role: "user", content: "Please improve calculator behavior." },
      { role: "assistant", content: "The provider stopped halfway through this answer." },
    ]);
    expect(branch.session.title).toBe("Parser implementation（分支）");
    expect(branch.session.model).toBe("openai/gpt-6-luna");
    expect(branch.session.traceId).toBe(session.id);

    const removedEditedBranch = await fetch(`${baseUrl}/api/sessions/${editedBranchResult.session.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(removedEditedBranch.status).toBe(200);
    const removedBranch = await fetch(`${baseUrl}/api/sessions/${branch.session.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(removedBranch.status).toBe(200);

    const deleted = await fetch(`${baseUrl}/api/sessions/${session.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeSessionId: session.id }),
    });
    expect(deleted.status).toBe(200);
    const result = await deleted.json() as { deleted: boolean; activeSessionId?: string };
    expect(result.deleted).toBe(true);
    expect(result).not.toHaveProperty("activeSessionId");

    const removedSession = await fetch(`${baseUrl}/api/sessions/${session.id}`);
    expect(removedSession.status).toBe(404);
    const afterDelete = await fetch(`${baseUrl}/api/sessions`);
    expect(afterDelete.status).toBe(200);
    const remaining = await afterDelete.json() as { sessions: Array<{ id: string }> };
    expect(remaining.sessions.some((item) => item.id === session.id)).toBe(false);
    expect(remaining.sessions).toHaveLength(0);

    const reopenedServer = await startServer({ port: 0 });
    try {
      const afterRestart = await fetch(`http://127.0.0.1:${reopenedServer.port}/api/sessions`);
      expect(afterRestart.status).toBe(200);
      expect(await afterRestart.json()).toEqual({ sessions: [] });
    } finally {
      await reopenedServer.close();
    }
  } finally {
    await server.close();
  }
}, 60_000);

test("subagent history route restores child run summaries for a parent session", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-subagent-history-api-"));
  temporaryDirectories.push(root);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = join(root, "workspace");
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(process.env.VIBEHARNESS_WORKSPACE_ROOT, { recursive: true });

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    const { session } = await created.json() as { session: { id: string } };
    const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT!);
    const workspaceIdentity = process.platform === "win32"
      ? workspace.toLocaleLowerCase()
      : workspace;
    const workspaceKey = createHash("sha256")
      .update(workspaceIdentity)
      .digest("hex")
      .slice(0, 24);
    const sessionDirectory = join(
      process.env.XDG_DATA_HOME!,
      "VibeHarness",
      "workspaces",
      workspaceKey,
      "sessions",
    );
    const childSessionId = "subagent-history-child";
    const startedAt = new Date().toISOString();
    await writeChildContext(sessionDirectory, {
      sessionId: childSessionId,
      parentSessionId: session.id,
      parentCallId: "task-call-1",
      task: "Inspect the workspace.",
      roleId: "reviewer",
      roleName: "Reviewer",
      instructions: "Review only.",
      maxTokens: 3_000,
      maxToolCalls: 4,
      depth: 1,
    });
    await startChildRun(sessionDirectory, childSessionId, {
      runId: "child-run-1",
      task: "Inspect the workspace.",
      startedAt,
    });
    await finishChildRun(sessionDirectory, childSessionId, "child-run-1", {
      status: "completed",
      endedAt: new Date().toISOString(),
      durationMs: 450,
      summary: "No issues found.",
      toolCalls: 2,
      usage: { inputTokens: 12, outputTokens: 3 },
      childResult: {
        valid: true,
        summary: "No issues found.",
        findings: [],
      },
    });

    const response = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/subagents`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      runs: [{
        parentSessionId: session.id,
        parentCallId: "task-call-1",
        childSessionId,
        runId: "child-run-1",
        role: "Reviewer",
        task: "Inspect the workspace.",
        status: "completed",
        output: "No issues found.",
        toolCalls: 2,
        durationMs: 450,
        usage: { inputTokens: 12, outputTokens: 3 },
        childResult: { valid: true, summary: "No issues found." },
      }],
    });
  } finally {
    await server.close();
  }
}, 60_000);

test("session run SSE preserves Read image attachments alongside live usage and run metrics", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-live-telemetry-api-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "22".repeat(32);
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "note.png"), ONE_PIXEL_PNG);

  const mockProvider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (!url.pathname.endsWith("/responses")) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      const body = await request.json() as {
        input?: Array<Record<string, unknown>>;
        tools?: Array<unknown>;
      };
      if (!body.tools?.length) {
        return new Response(
          [
            { type: "response.output_text.delta", delta: "{\"title\":\"Live Telemetry\"}" },
            { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5 } } },
          ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const last = body.input?.at(-1);
      const isSecondCall = last?.type === "function_call_output";
      const callId = "call_read_1";
      const toolItem = {
        type: "function_call",
        id: callId,
        call_id: callId,
        name: "read",
        arguments: JSON.stringify({ path: "note.png", modality: "image" }),
      };
      const events = !isSecondCall
        ? [
            { type: "response.output_item.added", item: toolItem },
            { type: "response.output_item.done", item: toolItem },
            {
              type: "response.completed",
              response: {
                usage: {
                  input_tokens: 40,
                  output_tokens: 16,
                  input_tokens_details: { cached_tokens: 10 },
                },
              },
            },
          ]
        : [
            { type: "response.output_text.delta", delta: "Done reading." },
            {
              type: "response.completed",
              response: {
                usage: {
                  input_tokens: 60,
                  output_tokens: 24,
                  input_tokens_details: { cached_tokens: 30 },
                },
              },
            },
          ];
      await Bun.sleep(60);
      return new Response(
        `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const providerResponse = await fetch(`${baseUrl}/api/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Live Telemetry Mock",
        baseUrl: `http://127.0.0.1:${mockProvider.port}/v1`,
        apiKey: "mock-key",
        models: [{ id: "mock-responses" }],
      }),
    });
    expect(providerResponse.status).toBe(200);
    const { provider } = await providerResponse.json() as { provider: { id: string } };
    const modelId = `custom/${provider.id}/mock-responses`;

    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };

    const runResponse = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "Read note.png visually and answer.",
        model: modelId,
        permissionMode: "full",
      }),
    });
    expect(runResponse.status).toBe(200);
    const body = await runResponse.text();
    const events = body
      .split(/\r?\n\r?\n/)
      .filter(Boolean)
      .flatMap((frame) => {
        const dataLine = frame.split(/\r?\n/).find((line) => line.startsWith("data: "));
        return dataLine ? [JSON.parse(dataLine.slice(6)) as Record<string, unknown>] : [];
      });

    const sessionUsageEvents = events.filter((event) => event.type === "session_usage");
    const firstSessionUsageIndex = events.findIndex((event) => event.type === "session_usage");
    const firstToolResultIndex = events.findIndex((event) => event.type === "tool_result");
    const doneIndex = events.findIndex((event) => event.type === "done");
    const readResult = events.find((event) => event.type === "tool_result" && event.tool === "read");

    expect(sessionUsageEvents.length).toBeGreaterThanOrEqual(2);
    expect(firstSessionUsageIndex).toBeGreaterThan(-1);
    expect(firstToolResultIndex).toBeGreaterThan(-1);
    expect(doneIndex).toBeGreaterThan(-1);
    expect(firstSessionUsageIndex).toBeLessThan(firstToolResultIndex);
    expect(firstSessionUsageIndex).toBeLessThan(doneIndex);
    expect(readResult).toMatchObject({
      type: "tool_result",
      tool: "read",
      input: { path: "note.png", modality: "image" },
      result: `Image PNG (${ONE_PIXEL_PNG.length} bytes) attached. Inspect it directly.`,
      images: [{ mimeType: "image/png", data: ONE_PIXEL_PNG.toString("base64") }],
    });

    expect(sessionUsageEvents[0]).toMatchObject({
      type: "session_usage",
      sessionId: session.id,
      model: modelId,
      usage: {
        calls: 1,
        bySource: {
          chat: {
            calls: 1,
            cacheReported: true,
            cacheReadTokens: 10,
          },
        },
      },
    });
    expect(
      ((sessionUsageEvents[0] as { usage: { bySource: { chat: { recentSpeed: number[] } } } })
        .usage.bySource.chat.recentSpeed),
    ).toHaveLength(1);
    expect(
      ((sessionUsageEvents[1] as { usage: { bySource: { chat: { recentSpeed: number[] } } } })
        .usage.bySource.chat.recentSpeed),
    ).toHaveLength(2);

    const runMetricsBeforeDone = events.filter(
      (event, index) => event.type === "run_metrics" && index < doneIndex,
    );
    expect(runMetricsBeforeDone.length).toBeGreaterThanOrEqual(1);
    expect(runMetricsBeforeDone[0]).toMatchObject({
      type: "run_metrics",
      usage: { inputTokens: 30, outputTokens: 16, cacheReadTokens: 10 },
    });
    expect(typeof runMetricsBeforeDone[0]!.durationMs).toBe("number");
  } finally {
    await server.close();
    mockProvider.stop(true);
  }
}, 20_000);

test("session run SSE forwards rendered PDF pages as visible Read images", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-session-pdf-read-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "33".repeat(32);
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(workspace, { recursive: true });
  const pdfFixture = resolve(process.cwd(), "resources/marketplace/skills/theme-factory/theme-showcase.pdf");
  await writeFile(join(workspace, "reference.pdf"), await readFile(pdfFixture));

  const mockProvider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/responses")) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      const body = await request.json() as { input?: Array<Record<string, unknown>>; tools?: Array<unknown> };
      if (!body.tools?.length || body.input?.at(-1)?.type === "function_call_output") {
        const events = [
          { type: "response.output_text.delta", delta: "PDF inspected." },
          { type: "response.completed", response: { usage: { input_tokens: 20, output_tokens: 5 } } },
        ];
        return new Response(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      const toolItem = {
        type: "function_call",
        id: "call_pdf_read_1",
        call_id: "call_pdf_read_1",
        name: "read",
        arguments: JSON.stringify({ path: "reference.pdf", pages: "1", modality: "both" }),
      };
      const events = [
        { type: "response.output_item.added", item: toolItem },
        { type: "response.output_item.done", item: toolItem },
        { type: "response.completed", response: { usage: { input_tokens: 30, output_tokens: 8 } } },
      ];
      return new Response(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const providerResponse = await fetch(`${baseUrl}/api/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "PDF Read SSE Mock",
        baseUrl: `http://127.0.0.1:${mockProvider.port}/v1`,
        apiKey: "mock-key",
        models: [{ id: "mock-pdf-read" }],
      }),
    });
    expect(providerResponse.status).toBe(200);
    const { provider } = await providerResponse.json() as { provider: { id: string } };
    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };

    const response = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "Inspect reference.pdf visually and summarize it.",
        model: `custom/${provider.id}/mock-pdf-read`,
        permissionMode: "full",
      }),
    });
    expect(response.status).toBe(200);
    const events = (await response.text())
      .split(/\r?\n\r?\n/)
      .filter(Boolean)
      .flatMap((frame) => {
        const dataLine = frame.split(/\r?\n/).find((line) => line.startsWith("data: "));
        return dataLine ? [JSON.parse(dataLine.slice(6)) as Record<string, unknown>] : [];
      });
    const readResult = events.find((event) => event.type === "tool_result" && event.tool === "read");
    expect(readResult).toMatchObject({
      tool: "read",
      input: { path: "reference.pdf", pages: "1", modality: "both" },
      images: [{ mimeType: "image/jpeg", label: "PDF page 1" }],
    });
    expect((readResult?.images as Array<{ data?: string }> | undefined)?.[0]?.data?.length).toBeGreaterThan(100);
  } finally {
    await server.close();
    mockProvider.stop(true);
  }
}, 60_000);

test("session tail query aligns backward to a user message boundary instead of starting mid-turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-session-tail-"));
  temporaryDirectories.push(root);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = join(root, "workspace");
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(process.env.VIBEHARNESS_WORKSPACE_ROOT, { recursive: true });

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };

    const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT!);
    const workspaceIdentity = process.platform === "win32"
      ? workspace.toLocaleLowerCase()
      : workspace;
    const workspaceKey = createHash("sha256")
      .update(workspaceIdentity)
      .digest("hex")
      .slice(0, 24);
    const sessionDirectory = join(
      process.env.XDG_DATA_HOME!,
      "VibeHarness",
      "workspaces",
      workspaceKey,
      "sessions",
    );
    await writeSessionFixture(sessionDirectory, {
      id: session.id,
      createdAt: "2026-12-26T08:00:00.000Z",
      updatedAt: "2026-12-26T08:05:00.000Z",
      messages: [
        { role: "user", content: "Turn 1 prompt", createdAt: "2026-12-26T08:00:00.000Z" },
        { role: "assistant", content: "Turn 1 reply", createdAt: "2026-12-26T08:00:05.000Z" },
        { role: "user", content: "Turn 2 prompt", createdAt: "2026-12-26T08:01:00.000Z" },
        {
          role: "assistant",
          content: "",
          createdAt: "2026-12-26T08:01:02.000Z",
          toolCalls: [{ id: "c1", name: "calc", arguments: { expr: "1+1" } }],
        },
        { role: "tool", name: "calc", toolCallId: "c1", content: "2", createdAt: "2026-12-26T08:01:03.000Z" },
        {
          role: "assistant",
          content: "",
          createdAt: "2026-12-26T08:01:04.000Z",
          toolCalls: [{ id: "c2", name: "calc", arguments: { expr: "2+2" } }],
        },
        { role: "tool", name: "calc", toolCallId: "c2", content: "4", createdAt: "2026-12-26T08:01:05.000Z" },
        { role: "assistant", content: "Turn 2 final reply", createdAt: "2026-12-26T08:01:06.000Z" },
      ],
    });

    // With 8 total messages and tail=4, raw slice(-4) would start on the c2 tool-call assistant
    // message (index 4). Boundary alignment walks back to "Turn 2 prompt" (index 2).
    const response = await fetch(`${baseUrl}/api/sessions/${session.id}?tail=4`);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      session: {
        hasMoreBefore?: boolean;
        totalMessageCount?: number;
        messages: Array<{ role: string; content: string }>;
      };
    };

    expect(body.session.hasMoreBefore).toBe(true);
    expect(body.session.totalMessageCount).toBe(8);
    expect(body.session.messages[0]).toMatchObject({
      role: "user",
      content: "Turn 2 prompt",
    });
    expect(body.session.messages).toHaveLength(6);
    expect(body.session.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Turn 2 final reply",
    });

    // If tail=7 lands at Turn 1 assistant (index 1), walking back to Turn 1 user (index 0)
    // leaves no hidden earlier messages, so hasMoreBefore becomes false.
    const fullAligned = await fetch(`${baseUrl}/api/sessions/${session.id}?tail=7`);
    expect(fullAligned.status).toBe(200);
    const fullBody = await fullAligned.json() as {
      session: {
        hasMoreBefore?: boolean;
        messages: Array<{ role: string; content: string }>;
      };
    };
    expect(fullBody.session.hasMoreBefore).toBe(false);
    expect(fullBody.session.messages).toHaveLength(8);
    expect(fullBody.session.messages[0]).toMatchObject({
      role: "user",
      content: "Turn 1 prompt",
    });
  } finally {
    await server.close();
  }
}, 20_000);

test("subagent-fork creates a context-inheriting child agent with parent permission and model", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-subagent-fork-api-"));
  temporaryDirectories.push(root);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = join(root, "workspace");
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(process.env.VIBEHARNESS_WORKSPACE_ROOT, { recursive: true });

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    const { session } = await created.json() as { session: { id: string } };
    const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT!);
    const workspaceIdentity = process.platform === "win32"
      ? workspace.toLocaleLowerCase()
      : workspace;
    const workspaceKey = createHash("sha256")
      .update(workspaceIdentity)
      .digest("hex")
      .slice(0, 24);
    const sessionDirectory = join(
      process.env.XDG_DATA_HOME!,
      "VibeHarness",
      "workspaces",
      workspaceKey,
      "sessions",
    );

    const sessionFile = join(
      sessionDirectory,
      `${createHash("sha256").update(session.id).digest("hex")}.jsonl`,
    );
    await appendFile(sessionFile, [
      JSON.stringify({ type: "message", message: { role: "user", content: "Remember code ALPHA-42" } }),
      JSON.stringify({ type: "message", message: { role: "assistant", content: "Noted ALPHA-42." } }),
    ].join("\n") + "\n");

    const permRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/permission`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ permissionMode: "auto" }),
      },
    );
    expect(permRes.status).toBe(200);

    const modelRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/model`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "openai/gpt-5.4" }),
      },
    );
    expect(modelRes.status).toBe(200);

    const forkRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/subagent-fork`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ roleName: "Side chat" }),
      },
    );
    expect(forkRes.status).toBe(201);
    const forked = await forkRes.json() as {
      inheritedPermissionMode: string;
      session: {
        id: string;
        model?: string;
        messages: Array<{ role: string; content: string }>;
      };
    };

    expect(forked.inheritedPermissionMode).toBe("auto");
    expect(forked.session.id.startsWith("subagent-")).toBe(true);
    expect(forked.session.model).toBe("openai/gpt-5.4");
    expect(forked.session.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Remember code ALPHA-42"],
      ["assistant", "Noted ALPHA-42."],
    ]);

    // Updating parent permission propagates to the child while it stays on "inherit".
    await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/permission`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ permissionMode: "full" }),
      },
    );
    const childPermRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(forked.session.id)}/child-permission`,
    );
    expect(childPermRes.status).toBe(200);
    expect(await childPermRes.json()).toEqual({
      permissionMode: "inherit",
      inheritedPermissionMode: "full",
    });

    // Side-chat child sessions should not clutter the delegated subagent task list.
    const subagentsRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/subagents`,
    );
    expect(subagentsRes.status).toBe(200);
    expect(await subagentsRes.json()).toEqual({ runs: [] });
  } finally {
    await server.close();
  }
}, 20_000);

test("GET /api/sessions/:id reflects active compaction snapshot in usage.contextUsage", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-session-read-compaction-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "33".repeat(32);
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(workspace, { recursive: true });

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };

    const workspacePath = resolve(workspace);
    const workspaceIdentity = process.platform === "win32"
      ? workspacePath.toLocaleLowerCase()
      : workspacePath;
    const workspaceKey = createHash("sha256")
      .update(workspaceIdentity)
      .digest("hex")
      .slice(0, 24);
    const sessionDirectory = join(root, "data", "VibeHarness", "workspaces", workspaceKey, "sessions");
    const longText = "a".repeat(8_000);
    const fullMessages = [
      { role: "user", content: longText },
      { role: "assistant", content: longText },
      { role: "user", content: "Latest question" },
      { role: "assistant", content: "Latest answer" },
    ] as const;
    await writeSessionFixture(sessionDirectory, {
      id: session.id,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:01:00.000Z",
      messages: fullMessages,
    });
    await writePersistentSessionModel(sessionDirectory, session.id, "openai/gpt-5.4");
    await appendPersistentSessionUsage(sessionDirectory, session.id, {
      source: "chat",
      inputTokens: 191_000,
      outputTokens: 500,
      runId: "pre-compact",
      roundId: "pre-compact:1",
      providerId: "openai",
      model: "openai/gpt-5.4",
      contextWindow: 200_000,
      messageCount: 4,
      contextBreakdown: {
        system: 1_000,
        tools: 2_000,
        skills: 500,
        messages: 187_500,
        other: 0,
      },
    });
    await writeCompactionSnapshot(sessionDirectory, session.id, {
      sourceMessageCount: fullMessages.length,
      sourceDigest: digestMessages(fullMessages),
      providerId: "openai",
      model: "openai/gpt-5.4",
      providerBound: false,
      messages: [
        { role: "user", content: "[Compacted summary]" },
        { role: "assistant", content: "Latest answer" },
      ],
    });

    const response = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(session.id)}`);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      session: {
        usage: {
          contextUsage: {
            source: string;
            usedTokens: number;
            contextWindow?: number;
          };
        };
      };
    };
    expect(body.session.usage.contextUsage.source).toBe("estimate");
    expect(body.session.usage.contextUsage.usedTokens).toBeLessThan(20_000);
    expect(body.session.usage.contextUsage.contextWindow).toBe(200_000);
  } finally {
    await server.close();
  }
}, 20_000);

test("session run SSE forwards compaction lifecycle events and force-emits updated session_usage", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-live-compaction-sse-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "44".repeat(32);
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(workspace, { recursive: true });

  let chatCalls = 0;
  const mockProvider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (!url.pathname.endsWith("/responses")) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      const body = await request.json() as {
        tools?: Array<unknown>;
      };
      if (!body.tools?.length) {
        return new Response(
          [
            { type: "response.output_text.delta", delta: "{\"title\":\"Compacted Run\"}" },
            { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5 } } },
          ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      chatCalls += 1;
      if (chatCalls === 1) {
        return Response.json(
          { error: { message: "maximum context length exceeded" } },
          { status: 400 },
        );
      }
      return new Response(
        [
          { type: "response.output_text.delta", delta: "Recovered after compaction." },
          {
            type: "response.completed",
            response: {
              usage: { input_tokens: 25, output_tokens: 12 },
            },
          },
        ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const providerResponse = await fetch(`${baseUrl}/api/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Overflow Compaction Mock",
        baseUrl: `http://127.0.0.1:${mockProvider.port}/v1`,
        apiKey: "mock-key",
        models: [{ id: "mock-responses" }],
      }),
    });
    expect(providerResponse.status).toBe(200);
    const { provider } = await providerResponse.json() as { provider: { id: string } };
    const modelId = `custom/${provider.id}/mock-responses`;

    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };

    const workspacePath = resolve(workspace);
    const workspaceIdentity = process.platform === "win32"
      ? workspacePath.toLocaleLowerCase()
      : workspacePath;
    const workspaceKey = createHash("sha256")
      .update(workspaceIdentity)
      .digest("hex")
      .slice(0, 24);
    const sessionDirectory = join(root, "data", "VibeHarness", "workspaces", workspaceKey, "sessions");
    await writeSessionFixture(sessionDirectory, {
      id: session.id,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:10.000Z",
      messages: [
        { role: "user", content: "Earlier prompt 1" },
        { role: "assistant", content: "Earlier answer 1" },
        { role: "user", content: "Earlier prompt 2" },
        { role: "assistant", content: "Earlier answer 2" },
      ],
    });

    const runResponse = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "Trigger overflow compaction and recover.",
        model: modelId,
        permissionMode: "full",
      }),
    });
    expect(runResponse.status).toBe(200);
    const body = await runResponse.text();
    const events = body
      .split(/\r?\n\r?\n/)
      .filter(Boolean)
      .flatMap((frame) => {
        const dataLine = frame.split(/\r?\n/).find((line) => line.startsWith("data: "));
        return dataLine ? [JSON.parse(dataLine.slice(6)) as Record<string, unknown>] : [];
      });

    const startedIndex = events.findIndex((event) => event.type === "compaction_started");
    const completedIndex = events.findIndex((event) => event.type === "compaction_completed");
    const usageAfterCompactionIndex = events.findIndex(
      (event, index) => index > completedIndex && event.type === "session_usage",
    );
    expect(startedIndex).toBeGreaterThan(-1);
    expect(completedIndex).toBeGreaterThan(startedIndex);
    expect(usageAfterCompactionIndex).toBeGreaterThan(completedIndex);
    expect(events[startedIndex]).toMatchObject({
      type: "compaction_started",
      phase: "overflow",
    });
    expect(events[completedIndex]).toMatchObject({
      type: "compaction_completed",
      phase: "overflow",
      status: "completed",
    });
  } finally {
    await server.close();
    mockProvider.stop(true);
  }
}, 20_000);
