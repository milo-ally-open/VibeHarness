import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceWatcher, type WorkspaceChange } from "./workspaceWatcher.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function makeWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-watch-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function waitForChange(changes: WorkspaceChange[]): Promise<WorkspaceChange> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const change = changes[0];
    if (change) return change;
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  }
  throw new Error("Workspace watcher did not emit a change in time.");
}

test("reports regular file changes and ignores generated directories", async () => {
  const root = await makeWorkspace();
  const changes: WorkspaceChange[] = [];
  const watcher = createWorkspaceWatcher({
    root,
    debounceMs: 30,
    onChange: (change) => changes.push(change),
  });
  try {
    await writeFile(join(root, "one.txt"), "one");
    await writeFile(join(root, "two.txt"), "two");
    // Native watchers may deliver consecutive writes in separate batches.
    const deadline = Date.now() + 8_000;
    const observed = new Set<string>();
    while (Date.now() < deadline) {
      for (const change of changes) {
        expect(change.root).toBe(root);
        expect(change.git).toBe(false);
        for (const path of change.paths) observed.add(path);
      }
      if (observed.has("one.txt") && observed.has("two.txt")) break;
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    expect([...observed]).toContain("one.txt");
    expect([...observed]).toContain("two.txt");

    changes.length = 0;
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "node_modules", "ignored.txt"), "ignored");
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    expect(changes.flatMap((change) => change.paths)
      .filter((path) => path.startsWith("node_modules"))).toEqual([]);
  } finally {
    watcher.close();
  }
});

test("reports repository metadata changes separately from workspace paths", async () => {
  const root = await makeWorkspace();
  const changes: WorkspaceChange[] = [];
  const watcher = createWorkspaceWatcher({
    root,
    debounceMs: 20,
    onChange: (change) => changes.push(change),
  });
  try {
    await mkdir(join(root, ".git"));
    await writeFile(join(root, ".git", "index"), "index");
    const change = await waitForChange(changes);
    expect(change.git).toBe(true);
    expect(change.paths).toEqual([]);
  } finally {
    watcher.close();
  }
});

test("close cancels pending notifications and stops watching", async () => {
  const root = await makeWorkspace();
  const changes: WorkspaceChange[] = [];
  const watcher = createWorkspaceWatcher({
    root,
    debounceMs: 80,
    onChange: (change) => changes.push(change),
  });
  await writeFile(join(root, "before-close.txt"), "pending");
  watcher.close();
  await writeFile(join(root, "after-close.txt"), "ignored");
  await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  expect(changes).toEqual([]);
});
