import { afterEach, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolCatalogToken, createRuntime, createToolCatalog } from "@vibeharness/sdk";
import { persistentSessions } from "../../context/Sessions/sessions.js";
import { restoreWorkspaceCheckpoint } from "../../context/Checkpoints/checkpoints.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { deleteFile } from "./deleteFileTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("EnhanceTool can narrow delete_file path length and SpecTool reports the active bound", async () => {
  const fixture = await createRuntimeFixture("delete-file-program");
  const target = join(fixture.workspaceRoot, "note.txt");
  await writeFile(target, "keep me", "utf8");

  try {
    const catalog = fixture.runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "delete_file",
      change: { operation: "set_max_path_length", value: 4 },
    }, { sessionId: "delete-program", runId: "delete-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "delete_file" }, {
      sessionId: "delete-program",
      runId: "delete-spec",
    }, "meta");
    const result = await catalog.execute("delete_file", { path: "note.txt" }, {
      sessionId: "delete-program",
      runId: "delete-call",
    });

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxPathLength: 4 },
    });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("4-character limit");
    expect(await readFile(target, "utf8")).toBe("keep me");
  } finally {
    await fixture.runtime.dispose();
  }
});

test("deletes a regular file and restores it from the run checkpoint", async () => {
  const fixture = await createRuntimeFixture("delete-file");
  const target = join(fixture.workspaceRoot, "note.txt");
  await writeFile(target, "recover me", "utf8");

  try {
    const result = await fixture.runtime.get(ToolCatalogToken).execute("delete_file", {
      path: "note.txt",
    }, { sessionId: "delete-session", runId: "delete-run" });

    expect(result.isError).toBeUndefined();
    expect(result.fileChanges).toEqual([{
      path: "note.txt",
      operation: "delete_file",
      added: 0,
      removed: 1,
    }]);
    await expect(readFile(target, "utf8")).rejects.toThrow();
    await restoreWorkspaceCheckpoint({
      sessionsDirectory: fixture.sessionsDirectory,
      sessionId: "delete-session",
      checkpointId: "delete-run",
      workspaceRoot: fixture.workspaceRoot,
    });
    expect(await readFile(target, "utf8")).toBe("recover me");
  } finally {
    await fixture.runtime.dispose();
  }
});

test("deletes and restores a symbolic link without touching its target", async () => {
  const fixture = await createRuntimeFixture("delete-link");
  const target = join(fixture.workspaceRoot, "target.txt");
  const alias = join(fixture.workspaceRoot, "alias.txt");
  await writeFile(target, "target stays", "utf8");
  await symlink("target.txt", alias);

  try {
    const result = await fixture.runtime.get(ToolCatalogToken).execute("delete_file", {
      path: "alias.txt",
    }, { sessionId: "link-session", runId: "link-run" });

    expect(result.isError).toBeUndefined();
    await expect(lstat(alias)).rejects.toThrow();
    expect(await readFile(target, "utf8")).toBe("target stays");
    await restoreWorkspaceCheckpoint({
      sessionsDirectory: fixture.sessionsDirectory,
      sessionId: "link-session",
      checkpointId: "link-run",
      workspaceRoot: fixture.workspaceRoot,
    });
    expect((await lstat(alias)).isSymbolicLink()).toBe(true);
    expect(await readlink(alias)).toBe("target.txt");
  } finally {
    await fixture.runtime.dispose();
  }
});

test("refuses directories, protected paths, and workspace escapes", async () => {
  const fixture = await createRuntimeFixture("delete-guard");
  await mkdir(join(fixture.workspaceRoot, "folder"));
  await writeFile(join(fixture.protectedRoot, "agent.ts"), "protected", "utf8");

  try {
    const catalog = fixture.runtime.get(ToolCatalogToken);
    const context = { sessionId: "guard-session", runId: "guard-run" };
    const directory = await catalog.execute("delete_file", { path: "folder" }, context);
    const protectedFile = await catalog.execute("delete_file", {
      path: "../protected/agent.ts",
    }, context);
    const escape = await catalog.execute("delete_file", { path: "../outside.txt" }, context);

    expect(directory.isError).toBe(true);
    expect(protectedFile.isError).toBe(true);
    expect(escape.isError).toBe(true);
    expect(await readFile(join(fixture.protectedRoot, "agent.ts"), "utf8")).toBe("protected");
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
      { plugin: deleteFile, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return { workspaceRoot, protectedRoot, sessionsDirectory, runtime };
}
