import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedSinceRead,
  forgetRead,
  recordRead,
  recordWrite,
} from "./readState.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test("tracks external file changes and refreshes the baseline after a write", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-state-"));
  roots.push(root);
  const file = join(root, "source.ts");
  await writeFile(file, "const value = 1;", "utf8");

  expect(await changedSinceRead(file)).toBe(false);
  await recordRead(file);
  expect(await changedSinceRead(file)).toBe(false);

  await writeFile(file, "const value = 2;", "utf8");
  expect(await changedSinceRead(file)).toBe(true);

  await recordWrite(file);
  expect(await changedSinceRead(file)).toBe(false);

  await rm(file);
  expect(await changedSinceRead(file)).toBe(true);
  forgetRead(file);
  expect(await changedSinceRead(file)).toBe(false);
});
