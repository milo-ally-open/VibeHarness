import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertCancelMarkerInsideTempRoot } from "./path-boundary.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("accepts a regular host cancellation marker in a private temp directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-sandbox-temp-"));
  roots.push(root);
  const privateTemp = join(root, "mb-random");
  await mkdir(privateTemp);
  const cancelFile = join(privateTemp, "cancel");
  await writeFile(cancelFile, "");

  expect(() => assertCancelMarkerInsideTempRoot(root, cancelFile)).not.toThrow();
});

test("rejects cancellation markers outside the per-run temp directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-sandbox-temp-"));
  roots.push(root);
  const outside = join(root, "cancel-target");
  await writeFile(outside, "");

  expect(() => assertCancelMarkerInsideTempRoot(root, outside)).toThrow(
    "sandbox cancel marker must be inside a private temp directory",
  );
});
