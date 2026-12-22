import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPartialResponse, writePartialResponse } from "./partialResponse.js";
import {
  appendTurnEnded,
  appendTurnStarted,
  appendApprovalRequested,
  appendApprovalResolved,
  appendCompactionEnded,
  appendCompactionStarted,
  appendQueuedPrompt,
  deleteTurnHistory,
  readTurnHistory,
  readCompactionHistory,
  readQueuedPrompts,
  recoverInterruptedTurns,
  settleQueuedPrompt,
} from "./turnJournal.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("projects completed, failed and open turns without changing the conversation transcript", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-turn-journal-"));
  directories.push(directory);
  await appendTurnStarted(directory, "session-a", { runId: "run-a", model: "model-a", mode: "plan" });
  await appendTurnEnded(directory, "session-a", { runId: "run-a", status: "completed" });
  await appendTurnStarted(directory, "session-a", { runId: "run-b" });
  await appendTurnEnded(directory, "session-a", {
    runId: "run-b",
    status: "error",
    error: "provider unavailable",
  });
  await appendTurnStarted(directory, "session-a", { runId: "run-c" });

  const turns = await readTurnHistory(directory, "session-a");
  expect(turns).toHaveLength(3);
  expect(turns[0]).toMatchObject({ runId: "run-a", model: "model-a", mode: "plan", status: "completed" });
  expect(turns[1]).toMatchObject({
    runId: "run-b",
    status: "error",
    error: "provider unavailable",
  });
  expect(turns[2]?.runId).toBe("run-c");
  expect(turns[2]?.status).toBeUndefined();
});

test("marks an unclosed turn interrupted once when a session is reopened", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-turn-recovery-"));
  directories.push(directory);
  await appendTurnStarted(directory, "session-a", { runId: "run-a" });

  const recovered = await recoverInterruptedTurns(directory, "session-a");
  const reopened = await recoverInterruptedTurns(directory, "session-a");

  expect(recovered).toHaveLength(1);
  expect(recovered[0]).toMatchObject({ runId: "run-a", status: "interrupted", recovered: true });
  expect(reopened).toEqual(recovered);
});

test("replays approval decisions and denies unresolved approvals during recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-turn-approvals-"));
  directories.push(directory);
  await appendTurnStarted(directory, "session-a", { runId: "run-a" });
  await appendApprovalRequested(directory, "session-a", {
    runId: "run-a",
    approvalId: "approval-1",
    tool: "write",
  });
  await appendApprovalResolved(directory, "session-a", {
    runId: "run-a",
    approvalId: "approval-1",
    approved: true,
    reason: "user",
  });
  await appendApprovalRequested(directory, "session-a", {
    runId: "run-a",
    approvalId: "approval-2",
    tool: "exec",
  });

  const [turn] = await recoverInterruptedTurns(directory, "session-a");

  expect(turn?.status).toBe("interrupted");
  expect(turn?.approvals).toHaveLength(2);
  expect(turn?.approvals?.[0]).toMatchObject({
    approvalId: "approval-1",
    tool: "write",
    approved: true,
    reason: "user",
  });
  expect(turn?.approvals?.[1]).toMatchObject({
    approvalId: "approval-2",
    tool: "exec",
    approved: false,
    reason: "interrupted",
  });
});

test("recovers queued prompts until they are delivered or discarded", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-turn-queue-"));
  directories.push(directory);
  await appendQueuedPrompt(directory, "session-a", { id: "queue-1", text: "Continue after restart." });
  await appendQueuedPrompt(directory, "session-a", { id: "queue-2", text: "A second instruction." });

  expect(await readQueuedPrompts(directory, "session-a")).toMatchObject([
    { id: "queue-1", text: "Continue after restart." },
    { id: "queue-2", text: "A second instruction." },
  ]);

  await settleQueuedPrompt(directory, "session-a", { id: "queue-1", outcome: "delivered" });
  await settleQueuedPrompt(directory, "session-a", { id: "queue-2", outcome: "discarded" });

  expect(await readQueuedPrompts(directory, "session-a")).toEqual([]);
});

test("records compaction mode and marks an interrupted compaction once on recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-turn-compaction-"));
  directories.push(directory);
  await appendCompactionStarted(directory, "session-a", {
    id: "compact-1",
    providerId: "openai-responses",
    model: "model-a",
  });
  await appendCompactionEnded(directory, "session-a", {
    id: "compact-1",
    status: "completed",
    mode: "provider",
  });
  await appendCompactionStarted(directory, "session-a", {
    id: "compact-2",
    providerId: "deepseek-messages",
  });

  const beforeRecovery = await readCompactionHistory(directory, "session-a");
  expect(beforeRecovery).toMatchObject([
    { id: "compact-1", status: "completed", mode: "provider", model: "model-a" },
    { id: "compact-2", providerId: "deepseek-messages" },
  ]);
  expect(beforeRecovery[1]?.status).toBeUndefined();

  await recoverInterruptedTurns(directory, "session-a");
  const recovered = await readCompactionHistory(directory, "session-a");
  await recoverInterruptedTurns(directory, "session-a");

  expect(recovered[1]).toMatchObject({ id: "compact-2", status: "interrupted" });
  expect(await readCompactionHistory(directory, "session-a")).toEqual(recovered);
});

test("preserves a torn final record before appending the next lifecycle entry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-turn-tail-"));
  directories.push(directory);
  await appendTurnStarted(directory, "session-a", { runId: "run-a" });
  const [journalFile] = await readdir(directory);
  expect(journalFile).toBeDefined();
  await writeFile(join(directory, journalFile!), "{partial", { flag: "a" });

  await appendTurnStarted(directory, "session-a", { runId: "run-b" });

  const raw = await readFile(join(directory, journalFile!), "utf8");
  const lines = raw.trim().split(/\r?\n/);
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[1]!).runId).toBe("run-b");
  expect(await readdir(directory)).toHaveLength(2);
});

test("deletes the session lifecycle journal with its session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-turn-delete-"));
  directories.push(directory);
  await appendTurnStarted(directory, "session-a", { runId: "run-a" });
  await writePartialResponse(directory, "session-a", {
    runId: "run-a",
    iteration: 1,
    content: "unfinished output",
  });
  const [journalFile] = await readdir(directory);
  await writeFile(join(directory, `${journalFile}.123.partial`), "broken tail");
  await writeFile(join(directory, `${journalFile}.response.partial.temp-id.tmp`), "incomplete");

  await deleteTurnHistory(directory, "session-a");

  expect(await readTurnHistory(directory, "session-a")).toEqual([]);
  expect(await readPartialResponse(directory, "session-a")).toBeUndefined();
  expect(await readdir(directory)).toEqual([]);
});
