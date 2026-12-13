import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTextFile, shapeTextFile } from "./textFile.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("reads UTF-8 text with BOM and preserves its line ending when reshaping", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-text-file-"));
  roots.push(root);
  const path = join(root, "note.txt");
  await writeFile(path, Buffer.from("\uFEFFone\r\ntwo\r\n", "utf8"));

  const result = await readTextFile(path);

  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  expect(result.file.content).toBe("one\r\ntwo\r\n");
  expect(result.file.originalText).toBe("\uFEFFone\r\ntwo\r\n");
  expect(shapeTextFile("one\nupdated\n", result.file)).toBe("\uFEFFone\r\nupdated\r\n");
});

test("rejects binary and invalid UTF-8 files without decoding them lossily", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-text-file-invalid-"));
  roots.push(root);
  const binaryPath = join(root, "binary.bin");
  const invalidPath = join(root, "invalid.txt");
  await writeFile(binaryPath, Buffer.from([0x61, 0x00, 0x62]));
  await writeFile(invalidPath, Buffer.from([0x61, 0xff, 0x62]));

  expect(await readTextFile(binaryPath)).toMatchObject({ ok: false, reason: "binary" });
  expect(await readTextFile(invalidPath)).toMatchObject({ ok: false, reason: "not-utf8" });
});

test("reports missing, directory, and oversized paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-text-file-limits-"));
  roots.push(root);
  const directory = join(root, "directory");
  const oversized = join(root, "oversized.txt");
  await mkdir(directory);
  await writeFile(oversized, Buffer.alloc(4 * 1024 * 1024 + 1, 0x61));

  expect(await readTextFile(join(root, "missing.txt"))).toMatchObject({
    ok: false,
    reason: "missing",
  });
  expect(await readTextFile(directory)).toMatchObject({ ok: false, reason: "directory" });
  expect(await readTextFile(oversized)).toMatchObject({ ok: false, reason: "too-large" });
});
