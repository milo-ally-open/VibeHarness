import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_MEMORY_ACTIVITY_ITEMS,
  appendMemoryActivity,
  readMemoryActivity,
} from "./memoryActivity.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

test("automatic memory activity keeps bounded metadata without memory content", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-memory-activity-"));
  temporaryDirectories.push(workspace);
  await Promise.all(Array.from({ length: MAX_MEMORY_ACTIVITY_ITEMS + 7 }, (_, index) =>
    appendMemoryActivity(workspace, {
      at: new Date(index * 1_000).toISOString(),
      scope: index % 2 ? "project" : "user",
      name: `fact-${index}`,
      action: index % 2 ? "updated" : "written",
    })));

  const activity = await readMemoryActivity(workspace);
  expect(activity).toHaveLength(MAX_MEMORY_ACTIVITY_ITEMS);
  expect(activity[0]?.name).toBe(`fact-${MAX_MEMORY_ACTIVITY_ITEMS + 6}`);
  expect(activity.at(-1)?.name).toBe("fact-7");
  expect(JSON.stringify(activity)).not.toContain("content");
});

test("invalid or unversioned activity is ignored", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-memory-activity-invalid-"));
  temporaryDirectories.push(workspace);
  const directory = join(workspace, ".vibeharness", "memory");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "activity.json"), JSON.stringify({
    version: 1,
    items: [{ at: "today", scope: "project", name: "bad", action: "deleted", content: "private" }],
  }));
  expect(await readMemoryActivity(workspace)).toEqual([]);
});
