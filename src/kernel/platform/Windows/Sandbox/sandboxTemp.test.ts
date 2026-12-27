import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupOldSandboxTempDirs } from "./sandboxTemp.js";

test("cleans only expired direct per-run temp directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-sandbox-temp-"));
  const old = join(root, "mb-12345678-1234-1234-1234-123456789abc");
  const fresh = join(root, "mb-abcdef12-abcd-abcd-abcd-abcdef123456");
  const unrelated = join(root, "other-data");
  const outside = await mkdtemp(join(tmpdir(), "vibeharness-sandbox-outside-"));
  const link = join(root, "mb-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
  const now = Date.now();
  try {
    await mkdir(old);
    await writeFile(join(old, "marker"), "old");
    await utimes(old, new Date(now - 25 * 60 * 60 * 1_000), new Date(now - 25 * 60 * 60 * 1_000));
    await mkdir(fresh);
    await mkdir(unrelated);
    await writeFile(join(outside, "keep"), "safe");
    await symlink(outside, link, "junction");

    expect(await cleanupOldSandboxTempDirs(root, now)).toBe(1);
    expect(await readdir(root)).toEqual(expect.arrayContaining([
      "mb-abcdef12-abcd-abcd-abcd-abcdef123456",
      "mb-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "other-data",
    ]));
    expect(await readdir(outside)).toEqual(["keep"]);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
