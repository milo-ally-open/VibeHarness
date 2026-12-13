import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import { persistentSessions } from "../../context/Sessions/sessions.js";
import { restoreWorkspaceCheckpoint } from "../../context/Checkpoints/checkpoints.js";
import { edit } from "./editTool.js";
import { read } from "../ReadTool/readTool.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("EnhanceTool changes the edit replacement limit while preserving exact-match behavior", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-edit-program-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  const target = join(workspaceRoot, "note.txt");
  await writeFile(target, "before", "utf8");
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "edit-program.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: edit, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "edit",
      change: { operation: "set_max_replacement_bytes", value: 1 },
    }, { sessionId: "edit-program", runId: "edit-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "edit" }, {
      sessionId: "edit-program",
      runId: "edit-spec",
    }, "meta");
    const rejected = await catalog.execute("edit", {
      path: "note.txt",
      oldText: "before",
      newText: "after",
    }, { sessionId: "edit-program", runId: "edit-call" });

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxReplacementBytes: 1 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("1-byte limit");
    expect(await readFile(target, "utf8")).toBe("before");
  } finally {
    await runtime.dispose();
  }
});

test("edit tool captures a restorable session/run checkpoint", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-edit-checkpoint-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  const target = join(workspaceRoot, "note.txt");
  await writeFile(target, "before value", "utf8");

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "edit-checkpoint.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: read, config: { workspaceRoot, protectedRoot } },
      { plugin: edit, config: { workspaceRoot, protectedRoot } },
    ],
  });

  try {
    const readResult = await runtime.get(ToolCatalogToken).execute("read", {
      path: "note.txt",
    }, { sessionId: "session-1", runId: "run-1" });
    expect(readResult.isError).toBeUndefined();
    const result = await runtime.get(ToolCatalogToken).execute("edit", {
      path: "note.txt",
      oldText: "before",
      newText: "after",
    }, { sessionId: "session-1", runId: "run-1" });
    expect(result.isError).toBeUndefined();
    expect(result.fileChanges).toEqual([{
      path: "note.txt",
      operation: "edit_file",
      added: 1,
      removed: 1,
    }]);
    expect(result.content).not.toContain("changed on disk");
    expect(await readFile(target, "utf8")).toBe("after value");

    await restoreWorkspaceCheckpoint({
      sessionsDirectory,
      sessionId: "session-1",
      checkpointId: "run-1",
      workspaceRoot,
    });
    expect(await readFile(target, "utf8")).toBe("before value");
  } finally {
    await runtime.dispose();
  }
});

test("edit warns when the file changed after the Agent read it", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-edit-stale-read-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  const target = join(workspaceRoot, "note.txt");
  await writeFile(target, "current value", "utf8");

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "edit-stale-read.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: read, config: { workspaceRoot, protectedRoot } },
      { plugin: edit, config: { workspaceRoot, protectedRoot } },
    ],
  });

  try {
    await runtime.get(ToolCatalogToken).execute("read", {
      path: "note.txt",
    }, { sessionId: "session-1", runId: "run-1" });
    await writeFile(target, "external value", "utf8");

    const result = await runtime.get(ToolCatalogToken).execute("edit", {
      path: "note.txt",
      oldText: "external",
      newText: "agent",
    }, { sessionId: "session-1", runId: "run-2" });

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("changed on disk since your last read");
    expect(await readFile(target, "utf8")).toBe("agent value");
  } finally {
    await runtime.dispose();
  }
});

test("edit preserves BOM and CRLF and rejects binary or invalid UTF-8 files", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-edit-encoding-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  const crlfPath = join(workspaceRoot, "note.txt");
  const binaryPath = join(workspaceRoot, "binary.bin");
  const invalidPath = join(workspaceRoot, "invalid.txt");
  await writeFile(crlfPath, Buffer.from("\uFEFFfirst\r\nsecond\r\n", "utf8"));
  await writeFile(binaryPath, Buffer.from([0x61, 0x00, 0x62]));
  await writeFile(invalidPath, Buffer.from([0x61, 0xff, 0x62]));
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "edit-encoding.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: edit, config: { workspaceRoot, protectedRoot } },
    ],
  });

  try {
    const edited = await runtime.get(ToolCatalogToken).execute("edit", {
      path: "note.txt",
      oldText: "second",
      newText: "updated\nline",
    }, { sessionId: "session-1", runId: "run-1" });
    const binary = await runtime.get(ToolCatalogToken).execute("edit", {
      path: "binary.bin",
      oldText: "a",
      newText: "b",
    }, { sessionId: "session-1", runId: "run-2" });
    const invalid = await runtime.get(ToolCatalogToken).execute("edit", {
      path: "invalid.txt",
      oldText: "a",
      newText: "b",
    }, { sessionId: "session-1", runId: "run-3" });

    expect(edited.isError).toBeUndefined();
    expect(await readFile(crlfPath)).toEqual(Buffer.from("\uFEFFfirst\r\nupdated\r\nline\r\n", "utf8"));
    expect(binary.content).toContain("binary");
    expect(invalid.content).toContain("not-utf8");
    expect(await readFile(binaryPath)).toEqual(Buffer.from([0x61, 0x00, 0x62]));
    expect(await readFile(invalidPath)).toEqual(Buffer.from([0x61, 0xff, 0x62]));
  } finally {
    await runtime.dispose();
  }
});
