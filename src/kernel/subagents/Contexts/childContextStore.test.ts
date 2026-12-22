import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  deleteChildContext,
  readChildContext,
  readChildContexts,
  recoverInterruptedChildRuns,
  startChildRun,
  writeChildContext,
} from "./childContextStore.js";

test("child role context survives reload and is removed with its session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-child-context-"));
  try {
    const context = await writeChildContext(directory, {
      sessionId: "subagent-reviewer-1",
      parentSessionId: "parent-session",
      parentCallId: "task-call-1",
      task: "Review the patch.",
      roleId: "reviewer",
      roleName: "Reviewer",
      instructions: "Review only.",
      model: "openai/gpt-6-luna",
      reasoningEffort: "high",
      maxIterations: 42,
      maxTokens: 3_000,
      maxToolCalls: 4,
      deadlineMs: 12 * 60_000,
      depth: 1,
      tools: ["read"],
    });

    expect(await readChildContext(directory, context.sessionId)).toEqual(context);
    expect(context).toMatchObject({
      model: "openai/gpt-6-luna",
      reasoningEffort: "high",
      maxIterations: 42,
      deadlineMs: 12 * 60_000,
    });
    expect(await readChildContexts(directory)).toEqual([context]);
    await deleteChildContext(directory, context.sessionId);
    expect(await readChildContext(directory, context.sessionId)).toBeUndefined();
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("child role context persists explicit unlimited budgets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-child-unlimited-"));
  try {
    const context = await writeChildContext(directory, {
      sessionId: "subagent-unlimited",
      parentSessionId: "parent-session",
      task: "Continue until complete.",
      roleId: "general",
      roleName: "General",
      instructions: "Complete the task.",
      maxIterations: 0,
      maxTokens: null,
      maxToolCalls: null,
      deadlineMs: null,
      depth: 101,
    });
    expect(context).toMatchObject({
      maxIterations: 0,
      maxTokens: null,
      maxToolCalls: null,
      deadlineMs: null,
    });
    expect(context.depth).toBe(101);
    expect(await readChildContext(directory, context.sessionId)).toEqual(context);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("running child history is recovered as interrupted exactly once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-child-context-recovery-"));
  try {
    const context = await writeChildContext(directory, {
      sessionId: "subagent-interrupted-1",
      parentSessionId: "parent-session",
      task: "Inspect the patch.",
      roleId: "reviewer",
      roleName: "Reviewer",
      instructions: "Review only.",
      maxTokens: 3_000,
      maxToolCalls: 4,
      depth: 1,
    });
    await startChildRun(directory, context.sessionId, {
      runId: "child-run-1",
      task: "Inspect the patch.",
      startedAt: new Date(Date.now() - 1_000).toISOString(),
    });

    const recovered = await recoverInterruptedChildRuns(directory);
    expect(recovered[0]?.runs[0]).toMatchObject({
      runId: "child-run-1",
      status: "interrupted",
      summary: "子 Agent 在应用关闭时中断。",
      durationMs: expect.any(Number),
    });
    const endedAt = recovered[0]?.runs[0]?.endedAt;
    const recoveredAgain = await recoverInterruptedChildRuns(directory);
    expect(recoveredAgain[0]?.runs[0]?.endedAt).toBe(endedAt);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("invalid and mismatched child context records do not restore authority", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-child-context-invalid-"));
  try {
    const sessionId = "subagent-tampered";
    const digest = createHash("sha256").update(sessionId).digest("hex");
    await writeFile(join(directory, `${digest}.subagent.json`), JSON.stringify({
      sessionId,
      parentSessionId: "parent",
      roleId: "reviewer",
      roleName: "Reviewer",
      instructions: "Review.",
      maxTokens: 3_000,
      maxToolCalls: 4,
      depth: 1,
      tools: ["read", "exec", "write"],
      createdAt: "invalid-date",
    }));

    expect(await readChildContext(directory, sessionId)).toBeUndefined();
    expect(await readChildContexts(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
