import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "../server.js";
import {
  appendPersistentSessionUsage,
  createSessionUsageAnchor,
  writePersistentSessionModel,
} from "../../kernel/context/Sessions/sessions.js";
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
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(
  environmentKeys.map((key) => [key, process.env[key]]),
);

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
    const sessionFile = `${createHash("sha256").update(session.id).digest("hex")}.json`;
    await mkdir(sessionDirectory, { recursive: true });
    await writeFile(join(sessionDirectory, sessionFile), JSON.stringify({
      id: session.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [{ role: "user", content: "Please improve calculator behavior." }],
    }));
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
    expect(await savedModel.json()).toEqual({ model: "openai/gpt-6-luna" });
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
}, 15_000);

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
}, 15_000);
