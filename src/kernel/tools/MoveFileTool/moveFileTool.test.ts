import { afterEach, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolCatalogToken, createRuntime, createToolCatalog } from "@vibeharness/sdk";
import { persistentSessions } from "../../context/Sessions/sessions.js";
import { restoreWorkspaceCheckpoint } from "../../context/Checkpoints/checkpoints.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { moveFile } from "./moveFileTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("EnhanceTool can narrow move_file path length before moving entries", async () => {
  const fixture = await createRuntimeFixture("move-file-program");
  const source = join(fixture.workspaceRoot, "source.txt");
  await writeFile(source, "keep me", "utf8");

  try {
    const catalog = fixture.runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "move_file",
      change: { operation: "set_max_path_length", value: 4 },
    }, { sessionId: "move-program", runId: "move-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "move_file" }, {
      sessionId: "move-program",
      runId: "move-spec",
    }, "meta");
    const result = await catalog.execute("move_file", {
      from: "source.txt",
      to: "target.txt",
    }, { sessionId: "move-program", runId: "move-call" });

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxPathLength: 4 },
    });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("4-character limit");
    expect(await readFile(source, "utf8")).toBe("keep me");
  } finally {
    await fixture.runtime.dispose();
  }
});

test("moves a file and restores both paths from one checkpoint", async () => {
  const fixture = await createRuntimeFixture("move-file");
  const source = join(fixture.workspaceRoot, "source.txt");
  const destination = join(fixture.workspaceRoot, "nested", "destination.txt");
  await writeFile(source, "before\r\n", "utf8");

  try {
    const result = await fixture.runtime.get(ToolCatalogToken).execute("move_file", {
      from: "source.txt",
      to: "nested/destination.txt",
    }, { sessionId: "move-session", runId: "move-run" });

    expect(result.isError).toBeUndefined();
    expect(result.fileChanges).toEqual([
      { path: "source.txt", operation: "move_file", added: 0, removed: 1 },
      { path: "nested/destination.txt", operation: "move_file", added: 1, removed: 0 },
    ]);
    expect(await readFile(destination, "utf8")).toBe("before\r\n");
    await expect(readFile(source, "utf8")).rejects.toThrow();
    await restoreWorkspaceCheckpoint({
      sessionsDirectory: fixture.sessionsDirectory,
      sessionId: "move-session",
      checkpointId: "move-run",
      workspaceRoot: fixture.workspaceRoot,
    });
    expect(await readFile(source, "utf8")).toBe("before\r\n");
    await expect(readFile(destination, "utf8")).rejects.toThrow();
  } finally {
    await fixture.runtime.dispose();
  }
});

test("overwrites only when requested and restores both original files", async () => {
  const fixture = await createRuntimeFixture("move-overwrite");
  const source = join(fixture.workspaceRoot, "source.txt");
  const destination = join(fixture.workspaceRoot, "destination.txt");
  await writeFile(source, "source bytes", "utf8");
  await writeFile(destination, "destination bytes", "utf8");

  try {
    const catalog = fixture.runtime.get(ToolCatalogToken);
    const denied = await catalog.execute("move_file", {
      from: "source.txt",
      to: "destination.txt",
    }, { sessionId: "move-session", runId: "move-no-overwrite" });
    expect(denied.isError).toBe(true);
    expect(await readFile(source, "utf8")).toBe("source bytes");
    expect(await readFile(destination, "utf8")).toBe("destination bytes");

    const moved = await catalog.execute("move_file", {
      from: "source.txt",
      to: "destination.txt",
      overwrite: true,
    }, { sessionId: "move-session", runId: "move-overwrite" });
    expect(moved.isError).toBeUndefined();
    expect(await readFile(destination, "utf8")).toBe("source bytes");
    await restoreWorkspaceCheckpoint({
      sessionsDirectory: fixture.sessionsDirectory,
      sessionId: "move-session",
      checkpointId: "move-overwrite",
      workspaceRoot: fixture.workspaceRoot,
    });
    expect(await readFile(source, "utf8")).toBe("source bytes");
    expect(await readFile(destination, "utf8")).toBe("destination bytes");
  } finally {
    await fixture.runtime.dispose();
  }
});

test("moves a symbolic link itself and restores it without moving the referent", async () => {
  const fixture = await createRuntimeFixture("move-link");
  const target = join(fixture.workspaceRoot, "target.txt");
  const alias = join(fixture.workspaceRoot, "alias.txt");
  const movedAlias = join(fixture.workspaceRoot, "nested", "alias.txt");
  await writeFile(target, "target stays", "utf8");
  await symlink("target.txt", alias);

  try {
    const result = await fixture.runtime.get(ToolCatalogToken).execute("move_file", {
      from: "alias.txt",
      to: "nested/alias.txt",
    }, { sessionId: "link-session", runId: "link-run" });

    expect(result.isError).toBeUndefined();
    expect((await lstat(movedAlias)).isSymbolicLink()).toBe(true);
    expect(await readlink(movedAlias)).toBe("target.txt");
    await restoreWorkspaceCheckpoint({
      sessionsDirectory: fixture.sessionsDirectory,
      sessionId: "link-session",
      checkpointId: "link-run",
      workspaceRoot: fixture.workspaceRoot,
    });
    expect((await lstat(alias)).isSymbolicLink()).toBe(true);
    await expect(lstat(movedAlias)).rejects.toThrow();
    expect(await readFile(target, "utf8")).toBe("target stays");
  } finally {
    await fixture.runtime.dispose();
  }
});

test("rejects directories, protected paths, and workspace escapes", async () => {
  const fixture = await createRuntimeFixture("move-guard");
  await mkdir(join(fixture.workspaceRoot, "folder"));
  await writeFile(join(fixture.workspaceRoot, "source.txt"), "source", "utf8");
  await writeFile(join(fixture.protectedRoot, "agent.ts"), "protected", "utf8");

  try {
    const catalog = fixture.runtime.get(ToolCatalogToken);
    const context = { sessionId: "guard-session", runId: "guard-run" };
    const directory = await catalog.execute("move_file", {
      from: "folder",
      to: "moved-folder",
    }, context);
    const protectedFile = await catalog.execute("move_file", {
      from: "../protected/agent.ts",
      to: "agent.ts",
    }, context);
    const escape = await catalog.execute("move_file", {
      from: "source.txt",
      to: "../outside.txt",
    }, context);

    expect(directory.isError).toBe(true);
    expect(protectedFile.isError).toBe(true);
    expect(escape.isError).toBe(true);
    expect(await readFile(join(fixture.workspaceRoot, "source.txt"), "utf8")).toBe("source");
  } finally {
    await fixture.runtime.dispose();
  }
});

async function createRuntimeFixture(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-" + prefix + "-"));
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
      { plugin: createToolCatalog({ name: `${prefix}.catalog`, version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: moveFile, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return { workspaceRoot, protectedRoot, sessionsDirectory, runtime };
}
