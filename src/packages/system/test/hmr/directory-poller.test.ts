import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDirectoryPoller } from "../../src/hmr/directory-poller.js";

test("directory reconciliation detects changes and deletions without repeating acknowledged events", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-hmr-poll-"));
  const file = join(root, "nested", "plugin.ts");
  const ignored = join(root, "node_modules");
  const changes: string[] = [];
  await mkdir(join(root, "nested"));
  await mkdir(ignored);
  await writeFile(file, "initial");
  const poller = createDirectoryPoller(root, (path) => changes.push(path), {
    intervalMs: 25, recursive: true, filter: (path) => path.endsWith(".ts"),
  });
  const waitForChange = async (): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!changes.includes(file) && Date.now() < deadline) await Bun.sleep(20);
    expect(changes).toEqual([file]);
    changes.length = 0;
  };
  try {
    await writeFile(file, "changed contents");
    await waitForChange();
    await writeFile(file, "acknowledged native event");
    poller.acknowledge(file);
    await writeFile(join(ignored, "ignored.ts"), "ignored");
    await Bun.sleep(100);
    expect(changes).toEqual([]);
    await rm(file);
    await waitForChange();
    await writeFile(file, "new file");
    await waitForChange();
    poller.close();
    await writeFile(file, "after close");
    await Bun.sleep(80);
    expect(changes).toEqual([]);
  } finally {
    poller.close();
    await rm(root, { recursive: true, force: true });
  }
});
