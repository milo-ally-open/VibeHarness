import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  captureWorkspaceMutation,
  captureWorkspaceMutations,
  captureWorkspaceProcess,
  listWorkspaceCheckpoints,
  restoreWorkspaceCheckpoint,
} from "./checkpoints.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createRoots() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-checkpoints-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const sessionsDirectory = join(root, "sessions");
  await mkdir(workspaceRoot);
  await mkdir(sessionsDirectory);
  return { workspaceRoot, sessionsDirectory };
}

test("captures one run's first preimage and latest state, then restores its files", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  const existingFile = join(workspaceRoot, "existing.txt");
  const createdFile = join(workspaceRoot, "created.txt");
  await writeFile(existingFile, "before", "utf8");

  await captureWorkspaceMutation({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-1",
    workspaceRoot,
    path: "existing.txt",
    mutate: () => writeFile(existingFile, "after one", "utf8"),
  });
  await captureWorkspaceMutation({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-1",
    workspaceRoot,
    path: "existing.txt",
    mutate: () => writeFile(existingFile, "after two", "utf8"),
  });
  await captureWorkspaceMutation({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-1",
    workspaceRoot,
    path: "created.txt",
    mutate: () => writeFile(createdFile, "new file", "utf8"),
  });
  await captureWorkspaceMutation({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-1",
    workspaceRoot,
    path: "created.txt",
    mutate: () => writeFile(createdFile, "updated new file", "utf8"),
  });

  const [checkpoint] = await listWorkspaceCheckpoints(sessionsDirectory, "session-1");
  expect(checkpoint?.id).toBe("run-1");
  expect(checkpoint?.status).toBe("complete");
  expect(checkpoint?.files).toHaveLength(2);
  expect(checkpoint?.files.every((file) => file.restorable)).toBe(true);
  expect(checkpoint?.files.find((file) => file.path === "existing.txt")).toMatchObject({
    changed: true,
    added: 1,
    removed: 1,
  });
  expect(checkpoint?.files.find((file) => file.path === "created.txt")).toMatchObject({
    changed: true,
    added: 1,
    removed: 0,
  });

  const restored = await restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-1",
    workspaceRoot,
  });

  expect(restored.status).toBe("restored");
  expect((await listWorkspaceCheckpoints(sessionsDirectory, "session-1"))[0]?.status).toBe("restored");
  expect(await readFile(existingFile, "utf8")).toBe("before");
  await expect(readFile(createdFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  await expect(restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-1",
    workspaceRoot,
  })).rejects.toThrow("checkpoint is restored");
});

test("refuses to overwrite files changed since the checkpoint", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  const file = join(workspaceRoot, "conflict.txt");
  await writeFile(file, "before", "utf8");
  await captureWorkspaceMutation({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-1",
    workspaceRoot,
    path: "conflict.txt",
    mutate: () => writeFile(file, "agent change", "utf8"),
  });
  await writeFile(file, "external change", "utf8");

  await expect(restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-1",
    workspaceRoot,
  })).rejects.toThrow("file changed after this checkpoint");
  expect(await readFile(file, "utf8")).toBe("external change");
});

test("isolates checkpoint files by session and blocks snapshots over the size limit", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  const file = join(workspaceRoot, "large.bin");
  await writeFile(file, Buffer.alloc(4 * 1024 * 1024 + 1));
  await captureWorkspaceMutation({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-1",
    workspaceRoot,
    path: "large.bin",
    mutate: () => writeFile(file, Buffer.from("small")),
  });

  const [checkpoint] = await listWorkspaceCheckpoints(sessionsDirectory, "session-1");
  expect(checkpoint?.files[0]?.restorable).toBe(false);
  expect(await listWorkspaceCheckpoints(sessionsDirectory, "session-2")).toEqual([]);
  await expect(restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-1",
    workspaceRoot,
  })).rejects.toThrow("exceeds the snapshot limit");
});

test("records the resulting disk state even when a mutation reports failure", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  const file = join(workspaceRoot, "partial.txt");
  await writeFile(file, "before", "utf8");

  await expect(captureWorkspaceMutation({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-1",
    workspaceRoot,
    path: "partial.txt",
    mutate: async () => {
      await writeFile(file, "partial write", "utf8");
      throw new Error("tool failed after writing");
    },
  })).rejects.toThrow("tool failed after writing");

  const [checkpoint] = await listWorkspaceCheckpoints(sessionsDirectory, "session-1");
  expect(checkpoint?.status).toBe("complete");
  await restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-1",
    workspaceRoot,
  });
  expect(await readFile(file, "utf8")).toBe("before");
});

test("captures files created, deleted, and changed by a workspace process", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  const changedFile = join(workspaceRoot, "changed.txt");
  const deletedFile = join(workspaceRoot, "deleted.txt");
  const createdFile = join(workspaceRoot, "nested", "created.txt");
  await writeFile(changedFile, "before", "utf8");
  await writeFile(deletedFile, "delete me", "utf8");
  const ignoredFile = join(workspaceRoot, "node_modules", "package", "cache.txt");
  await mkdir(join(workspaceRoot, "node_modules", "package"), { recursive: true });
  await writeFile(ignoredFile, "ignore", "utf8");

  let fileChanges: readonly {
    path: string;
    operation: string;
    added?: number;
    removed?: number;
  }[] = [];
  await captureWorkspaceProcess({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-1",
    workspaceRoot,
    onFilesChanged: (changes) => { fileChanges = changes; },
    mutate: async () => {
      await writeFile(changedFile, "after", "utf8");
      await rm(deletedFile);
      await mkdir(join(workspaceRoot, "nested"), { recursive: true });
      await writeFile(createdFile, "new", "utf8");
      await writeFile(ignoredFile, "changed ignored file", "utf8");
      return "command result";
    },
  });

  const [checkpoint] = await listWorkspaceCheckpoints(sessionsDirectory, "session-1");
  expect(checkpoint?.files.map((file) => file.path).sort()).toEqual([
    "changed.txt",
    "deleted.txt",
    "nested/created.txt",
  ]);
  expect(fileChanges).toEqual([
    { path: "changed.txt", operation: "edit_file", added: 1, removed: 1 },
    { path: "deleted.txt", operation: "delete_file", added: 0, removed: 1 },
    { path: "nested/created.txt", operation: "write_file", added: 1, removed: 0 },
  ]);
  await restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-1",
    workspaceRoot,
  });
  expect(await readFile(changedFile, "utf8")).toBe("before");
  expect(await readFile(deletedFile, "utf8")).toBe("delete me");
  await expect(readFile(createdFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(ignoredFile, "utf8")).toBe("changed ignored file");
});

test("captures and restores symlink entries without following their targets", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  const target = join(workspaceRoot, "target.txt");
  const link = join(workspaceRoot, "alias.txt");
  await writeFile(target, "target stays", "utf8");
  await symlink("target.txt", link);

  await captureWorkspaceMutation({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-link",
    workspaceRoot,
    path: "alias.txt",
    mutate: () => unlink(link),
  });

  expect(await readFile(target, "utf8")).toBe("target stays");
  await restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-link",
    workspaceRoot,
  });
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  expect(await readlink(link)).toBe("target.txt");
  expect(await readFile(target, "utf8")).toBe("target stays");
});

test("captures multiple paths under one run before a move", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  const source = join(workspaceRoot, "source.txt");
  const destination = join(workspaceRoot, "destination.txt");
  await writeFile(source, "source before", "utf8");
  await writeFile(destination, "destination before", "utf8");

  await captureWorkspaceMutations({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-move",
    workspaceRoot,
    paths: ["source.txt", "destination.txt"],
    mutate: async () => {
      await writeFile(destination, await readFile(source));
      await unlink(source);
    },
  });

  await restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-move",
    workspaceRoot,
  });
  expect(await readFile(source, "utf8")).toBe("source before");
  expect(await readFile(destination, "utf8")).toBe("destination before");
});

test("resumes a checkpoint restore after a process stopped between files", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  const firstFile = join(workspaceRoot, "first.txt");
  const secondFile = join(workspaceRoot, "second.txt");
  await writeFile(firstFile, "first before", "utf8");
  await writeFile(secondFile, "second before", "utf8");

  for (const [path, content] of [
    ["first.txt", "first after"],
    ["second.txt", "second after"],
  ] as const) {
    await captureWorkspaceMutation({
      sessionsDirectory,
      sessionId: "session-1",
      runId: "run-1",
      workspaceRoot,
      path,
      mutate: () => writeFile(join(workspaceRoot, path), content, "utf8"),
    });
  }

  const sessionKey = createHash("sha256").update("session-1").digest("hex");
  const runKey = createHash("sha256").update("run-1").digest("hex");
  const recordPath = join(sessionsDirectory, "checkpoints", sessionKey, `${runKey}.json`);
  const checkpointRecord = JSON.parse(await readFile(recordPath, "utf8")) as {
    status: string;
  };
  await writeFile(recordPath, JSON.stringify({
    ...checkpointRecord,
    status: "restoring",
  }), "utf8");
  await writeFile(firstFile, "first before", "utf8");

  const restored = await restoreWorkspaceCheckpoint({
    sessionsDirectory,
    sessionId: "session-1",
    checkpointId: "run-1",
    workspaceRoot,
  });

  expect(restored.status).toBe("restored");
  expect(await readFile(firstFile, "utf8")).toBe("first before");
  expect(await readFile(secondFile, "utf8")).toBe("second before");
});

test("skips build and cache artifact directories during workspace process snapshots", async () => {
  const { workspaceRoot, sessionsDirectory } = await createRoots();
  await mkdir(join(workspaceRoot, "dist"), { recursive: true });
  await mkdir(join(workspaceRoot, ".vibeharness-cache", "pdf"), { recursive: true });
  const srcFile = join(workspaceRoot, "app.ts");
  const distFile = join(workspaceRoot, "dist", "bundle.js");
  const cacheFile = join(workspaceRoot, ".vibeharness-cache", "pdf", "doc.json");
  await writeFile(srcFile, "const v = 1;", "utf8");
  await writeFile(distFile, "old bundle", "utf8");
  await writeFile(cacheFile, "old cache", "utf8");

  let changedPaths: string[] = [];
  await captureWorkspaceProcess({
    sessionsDirectory,
    sessionId: "session-1",
    runId: "run-ignore",
    workspaceRoot,
    onFilesChanged: (changes) => { changedPaths = changes.map((c) => c.path); },
    mutate: async () => {
      await writeFile(srcFile, "const v = 2;", "utf8");
      await writeFile(distFile, "new bundle", "utf8");
      await writeFile(cacheFile, "new cache", "utf8");
    },
  });

  expect(changedPaths).toEqual(["app.ts"]);
});
