import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPollingWatcher } from "./pollingWatcher.js";

test("polling detects new, edited and removed files while ignoring generated directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-polling-"));
  const changes: string[] = [];
  const watcher = createPollingWatcher({
    roots: () => [root], ignoredNames: new Set(["node_modules"]), intervalMs: 25,
    onChange: (paths) => changes.push(...paths),
  });
  const file = join(root, "SKILL.md");
  const waitForFile = async (): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!changes.includes(file) && Date.now() < deadline) await Bun.sleep(20);
    expect(changes).toContain(file);
    changes.length = 0;
  };
  try {
    await writeFile(file, "first");
    await waitForFile();
    await writeFile(file, "updated content");
    await waitForFile();
    await rm(file);
    await waitForFile();
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "node_modules", "ignored.txt"), "ignored");
    await Bun.sleep(100);
    expect(changes).toEqual([]);
  } finally {
    watcher.close();
    await rm(root, { recursive: true, force: true });
  }
});
