import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasValidGuiBuildCache, invalidateGuiBuildCache, writeGuiBuildCache } from "../../scripts/build/guiBuildCache.js";

test("GUI cache rejects changed, missing and unexpected output files", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-gui-cache-"));
  const output = join(root, "gui");
  const stamp = join(root, "cache.json");
  const asset = join(output, "assets", "app.js");
  try {
    await mkdir(join(output, "assets"), { recursive: true });
    await writeFile(join(output, "index.html"), "<html></html>");
    await writeFile(asset, "first");
    expect(await hasValidGuiBuildCache(stamp, output, "source")).toBe(false);
    await writeGuiBuildCache(stamp, output, "source");
    expect(await hasValidGuiBuildCache(stamp, output, "source")).toBe(true);
    expect(await hasValidGuiBuildCache(stamp, output, "changed")).toBe(false);
    await writeFile(asset, "other");
    expect(await hasValidGuiBuildCache(stamp, output, "source")).toBe(false);
    await writeFile(asset, "first");
    await writeFile(join(output, "unexpected.js"), "extra");
    expect(await hasValidGuiBuildCache(stamp, output, "source")).toBe(false);
    await rm(join(output, "unexpected.js"));
    await rm(asset);
    expect(await hasValidGuiBuildCache(stamp, output, "source")).toBe(false);
    await rm(join(output, "index.html"));
    await expect(writeGuiBuildCache(stamp, output, "source")).rejects.toThrow("GUI output is missing");
    await invalidateGuiBuildCache(stamp);
    expect(await hasValidGuiBuildCache(stamp, output, "source")).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
