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
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import {
  listWorkspaceCheckpoints,
  restoreWorkspaceCheckpoint,
} from "../../context/Checkpoints/checkpoints.js";
import { write } from "./writeTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("write tool captures a session/run checkpoint that can restore the prior file", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-write-checkpoint-"));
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
      { plugin: createToolCatalog({ name: "write-checkpoint.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: write, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const result = await runtime.get(ToolCatalogToken).execute("write", {
      path: "note.txt",
      content: "after",
    }, { sessionId: "session-1", runId: "run-1" });
    expect(result.isError).toBeUndefined();
    expect(result.fileChanges).toEqual([{
      path: "note.txt",
      operation: "write_file",
      added: 1,
      removed: 1,
    }]);
    expect(await readFile(target, "utf8")).toBe("after");
    expect(await listWorkspaceCheckpoints(sessionsDirectory, "session-1")).toHaveLength(1);

    await restoreWorkspaceCheckpoint({
      sessionsDirectory,
      sessionId: "session-1",
      checkpointId: "run-1",
      workspaceRoot,
    });
    expect(await readFile(target, "utf8")).toBe("before");
  } finally {
    await runtime.dispose();
  }
});

test("EnhanceTool changes the write size limit without changing workspace guards", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-write-program-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "write-program.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: write, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "write",
      change: { operation: "set_max_write_bytes", value: 1 },
    }, { sessionId: "write-program", runId: "write-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "write" }, {
      sessionId: "write-program",
      runId: "write-spec",
    }, "meta");
    const rejected = await catalog.execute("write", {
      path: "large.txt",
      content: "two",
    }, { sessionId: "write-program", runId: "write-call" });

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxWriteBytes: 1 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("1-byte write limit");
  } finally {
    await runtime.dispose();
  }
});

test("write preserves the existing file's BOM and line ending", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-write-shape-"));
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
  await writeFile(target, Buffer.from("\uFEFFbefore\r\n", "utf8"));
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "write-shape.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: write, config: { workspaceRoot, protectedRoot } },
    ],
  });

  try {
    const result = await runtime.get(ToolCatalogToken).execute("write", {
      path: "note.txt",
      content: "after\nreplacement\n",
    }, { sessionId: "session-1", runId: "run-1" });

    expect(result.isError).toBeUndefined();
    expect(await readFile(target)).toEqual(Buffer.from("\uFEFFafter\r\nreplacement\r\n", "utf8"));
  } finally {
    await runtime.dispose();
  }
});
