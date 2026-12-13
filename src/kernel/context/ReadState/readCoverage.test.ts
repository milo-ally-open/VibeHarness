import { expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyReadCoverage,
  clearReadCoverage,
  clearReadCoverageMemory,
} from "./readCoverage.js";
import { forgetRead, recordRead } from "./readState.js";

function contentHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function visibleResult(callId: string, content: string) {
  return [{ role: "tool" as const, name: "read", toolCallId: callId, content }];
}

it("stubs a repeated range only while its original output remains visible", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-coverage-"));
  const file = join(root, "sample.ts");
  const disk = "line 1\nline 2\nline 3\n";
  const output = "1: line 1\n2: line 2\n3: line 3\n... [end of file; 3 lines total]";
  const sessionId = "read-coverage-visible";
  await writeFile(file, disk, "utf8");
  await recordRead(file, contentHash(disk));

  try {
    expect(await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: [],
      input: { path: "sample.ts" },
      callId: "read-1",
      content: output,
    })).toBe(output);

    const stub = await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: visibleResult("read-1", output),
      input: { path: "sample.ts" },
      callId: "read-2",
      content: output,
    });
    expect(stub).toContain("Unchanged since your earlier read");

    expect(await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: visibleResult("read-1", "[read output elided: 100 chars]"),
      input: { path: "sample.ts" },
      callId: "read-3",
      content: output,
    })).toBe(output);
  } finally {
    clearReadCoverage(sessionId);
    await rm(root, { recursive: true, force: true });
  }
});

it("reuses a visible unchanged read across separate user turns", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-coverage-turns-"));
  const file = join(root, "sample.ts");
  const disk = "stable line\n";
  const output = "1: stable line\n... [end of file; 1 lines total]";
  const sessionId = "read-coverage-cross-turn";
  await writeFile(file, disk, "utf8");
  await recordRead(file, contentHash(disk));

  try {
    const firstTurnMessages = [{
      role: "user" as const,
      content: "Inspect sample.ts.",
    }];
    const firstResult = await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: firstTurnMessages,
      input: { path: "sample.ts" },
      callId: "read-first-turn",
      content: output,
    });
    const secondTurnMessages = [
      ...firstTurnMessages,
      ...visibleResult("read-first-turn", firstResult),
      { role: "assistant" as const, content: "The file is unchanged." },
      { role: "user" as const, content: "Check the same file again." },
    ];

    const secondResult = await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: secondTurnMessages,
      input: { path: "sample.ts" },
      callId: "read-second-turn",
      content: output,
    });

    expect(secondResult).toContain("Unchanged since your earlier read");
    expect(secondResult).not.toContain("stable line");
  } finally {
    clearReadCoverage(sessionId);
    await rm(root, { recursive: true, force: true });
  }
});

it("omits a covered prefix and records only the lines returned to the model", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-coverage-trim-"));
  const file = join(root, "sample.ts");
  const disk = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n");
  const firstOutput = [
    ...Array.from({ length: 5 }, (_, index) => `${index + 1}: line ${index + 1}`),
    "... [5 more lines of 10; use offset=6]",
  ].join("\n");
  const secondOutput = [
    ...Array.from({ length: 10 }, (_, index) => `${index + 1}: line ${index + 1}`),
    "... [end of file; 10 lines total]",
  ].join("\n");
  const sessionId = "read-coverage-trim";
  await writeFile(file, disk, "utf8");
  await recordRead(file, contentHash(disk));

  try {
    await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: [],
      input: { path: "sample.ts", offset: 1, limit: 5 },
      callId: "read-first",
      content: firstOutput,
    });

    const trimmed = await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: visibleResult("read-first", firstOutput),
      input: { path: "sample.ts", offset: 1, limit: 10 },
      callId: "read-second",
      content: secondOutput,
    });
    expect(trimmed).toContain("[Lines 1-5 unchanged");
    expect(trimmed).toContain("6: line 6");
    expect(trimmed).not.toContain("1: line 1");

    const repeatedTail = await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: [
        ...visibleResult("read-first", firstOutput),
        ...visibleResult("read-second", trimmed),
      ],
      input: { path: "sample.ts", offset: 6, limit: 5 },
      callId: "read-third",
      content: secondOutput,
    });
    expect(repeatedTail).toContain("Unchanged since your earlier read");
  } finally {
    clearReadCoverage(sessionId);
    await rm(root, { recursive: true, force: true });
  }
});

it("restores a bounded coverage snapshot after its in-memory state is cleared", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-coverage-restore-"));
  const storage = join(root, "sessions");
  const workspace = join(root, "workspace");
  const file = join(workspace, "sample.ts");
  const disk = "line 1\nline 2\n";
  const output = "1: line 1\n2: line 2\n... [end of file; 2 lines total]";
  const sessionId = "read-coverage-restore";
  await mkdir(workspace);
  await writeFile(file, disk, "utf8");
  await recordRead(file, contentHash(disk));

  try {
    await applyReadCoverage({
      sessionId,
      workspaceRoot: workspace,
      storageDirectory: storage,
      messages: [],
      input: { path: "sample.ts" },
      callId: "read-persisted",
      content: output,
    });
    clearReadCoverageMemory(sessionId, storage);
    forgetRead(file);

    const restored = await applyReadCoverage({
      sessionId,
      workspaceRoot: workspace,
      storageDirectory: storage,
      messages: visibleResult("read-persisted", output),
      input: { path: "sample.ts" },
      callId: "read-after-restart",
      content: output,
    });
    expect(restored).toContain("Unchanged since your earlier read");
  } finally {
    await clearReadCoverage(sessionId, storage);
    await rm(root, { recursive: true, force: true });
  }
});

it("invalidates changed-file coverage and ignores paths outside the workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-coverage-safe-"));
  const file = join(root, "sample.ts");
  const sessionId = "read-coverage-stale";
  const initial = "old line\n";
  const updated = "new line\n";
  const oldOutput = "1: old line\n... [end of file; 1 line total]";
  const newOutput = "1: new line\n... [end of file; 1 line total]";
  await writeFile(file, initial, "utf8");
  await recordRead(file, contentHash(initial));

  try {
    await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: [],
      input: { path: "sample.ts" },
      callId: "read-old",
      content: oldOutput,
    });
    await writeFile(file, updated, "utf8");
    await recordRead(file, contentHash(updated));

    expect(await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: visibleResult("read-old", oldOutput),
      input: { path: "sample.ts" },
      callId: "read-new",
      content: newOutput,
    })).toBe(newOutput);

    expect(await applyReadCoverage({
      sessionId,
      workspaceRoot: root,
      messages: [],
      input: { path: "../secret.ts" },
      callId: "read-outside",
      content: "outside result",
    })).toBe("outside result");
  } finally {
    clearReadCoverage(sessionId);
    await rm(root, { recursive: true, force: true });
  }
});
