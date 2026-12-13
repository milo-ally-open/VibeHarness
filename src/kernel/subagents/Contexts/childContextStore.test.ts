import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  deleteChildContext,
  readChildContext,
  readChildContexts,
  writeChildContext,
} from "./childContextStore.js";

test("child role context survives reload and is removed with its session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-child-context-"));
  try {
    const context = await writeChildContext(directory, {
      sessionId: "subagent-reviewer-1",
      parentSessionId: "parent-session",
      roleId: "reviewer",
      roleName: "Reviewer",
      instructions: "Review only.",
      maxTokens: 3_000,
      maxToolCalls: 4,
      depth: 1,
      tools: ["read"],
    });

    expect(await readChildContext(directory, context.sessionId)).toEqual(context);
    expect(await readChildContexts(directory)).toEqual([context]);
    await deleteChildContext(directory, context.sessionId);
    expect(await readChildContext(directory, context.sessionId)).toBeUndefined();
    expect(await readdir(directory)).toEqual([]);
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
