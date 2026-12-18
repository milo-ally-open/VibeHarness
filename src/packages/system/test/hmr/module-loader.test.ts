import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DevelopmentModuleLoader, resolveModuleCacheRoot } from "../../src/hmr/module-loader.js";

test("development plugin cache is rooted in the host project, not the selected workspace", () => {
  expect(resolveModuleCacheRoot("C:/apps/vibeharness")).toBe(
    resolve("C:/apps/vibeharness", "node_modules", ".vibeharness-cache"),
  );
});

test("concurrent Agent servers get separate plugin bundle outputs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-module-loader-"));
  const sourceRoot = join(directory, "bundle");
  const cacheRoot = join(directory, "cache");
  const modulePath = join(sourceRoot, "plugin.ts");
  try {
    await Bun.write(modulePath, `export default { name: "test.concurrent-plugin", version: "1" };`);
    const loaders = [
      new DevelopmentModuleLoader({ cacheRoot }),
      new DevelopmentModuleLoader({ cacheRoot }),
    ];
    const loaded = await Promise.all(loaders.map((loader) => loader.loadWithMetadata({
      modulePath,
      watchRoot: sourceRoot,
    })));
    expect(loaded.map((entry) => entry.plugin.name)).toEqual([
      "test.concurrent-plugin",
      "test.concurrent-plugin",
    ]);
    const [cacheDirectory] = await readdir(cacheRoot);
    expect(cacheDirectory).toBeDefined();
    const outputs = await readdir(join(cacheRoot, cacheDirectory!));
    expect(outputs).toHaveLength(2);
    expect(new Set(outputs).size).toBe(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("separate Bun processes cannot overwrite each other's in-flight plugin bundle", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-cross-process-loader-"));
  const sourceRoot = join(directory, "bundle");
  const cacheRoot = join(directory, "cache");
  const modulePath = join(sourceRoot, "plugin.ts");
  const loaderModule = new URL("../../src/hmr/module-loader.ts", import.meta.url).href;
  try {
    await Bun.write(modulePath, `export default { name: "test.cross-process-plugin", version: "1" };`);
    const script = `
      import { DevelopmentModuleLoader } from ${JSON.stringify(loaderModule)};
      const loader = new DevelopmentModuleLoader({ cacheRoot: ${JSON.stringify(cacheRoot)} });
      const loaded = await loader.loadWithMetadata({
        modulePath: ${JSON.stringify(modulePath)},
        watchRoot: ${JSON.stringify(sourceRoot)},
      });
      if (loaded.plugin.name !== "test.cross-process-plugin") process.exit(2);
    `;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, "-e", script], {
      cwd: process.cwd(),
      stdout: "pipe",
      stderr: "pipe",
    }));
    const results = await Promise.all(children.map(async (child) => ({
      exitCode: await child.exited,
      stdout: await new Response(child.stdout).text(),
      stderr: await new Response(child.stderr).text(),
    })));
    expect(results.map((result) => result.exitCode)).toEqual([0, 0]);
    const [cacheDirectory] = await readdir(cacheRoot);
    expect(cacheDirectory).toBeDefined();
    const outputs = await readdir(join(cacheRoot, cacheDirectory!));
    expect(outputs).toHaveLength(2);
    expect(new Set(outputs).size).toBe(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
