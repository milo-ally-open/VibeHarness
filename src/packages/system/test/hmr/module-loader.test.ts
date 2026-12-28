import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DevelopmentModuleLoader, resolveModuleCacheRoot } from "../../src/hmr/module-loader.js";

test("development plugin cache is rooted in the host project, not the selected workspace", () => {
  expect(resolveModuleCacheRoot("C:/apps/vibeharness")).toBe(
    resolve("C:/apps/vibeharness", "node_modules", ".vibeharness-cache"),
  );
});

test("bundled dependencies retain both canonical and watched directory identities", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-hmr-dependencies-"));
  const actual = join(root, "actual");
  const alias = join(root, "alias");
  try {
    await mkdir(actual);
    await symlink(actual, alias, process.platform === "win32" ? "junction" : "dir");
    await writeFile(join(actual, "dependency.ts"), 'export const name = "test.dependency";');
    await writeFile(join(actual, "plugin.ts"), 'import { name } from "./dependency"; export default { name };');
    const loaded = await new DevelopmentModuleLoader({ cacheRoot: join(root, "cache") }).loadWithMetadata({
      modulePath: join(alias, "plugin.ts"), watchRoot: alias,
    });
    expect(loaded.dependencies.has(join(alias, "dependency.ts"))).toBe(true);
    expect(loaded.dependencies.has(await realpath(join(actual, "dependency.ts")))).toBe(true);
    expect(loaded.dependencies.has(join(alias, "plugin.ts"))).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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
  const children: ReturnType<typeof Bun.spawn>[] = [];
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
      process.stdout.write("READY");
      await Bun.stdin.text();
    `;
    const workers = [0, 1].map(() => Bun.spawn([process.execPath, "-e", script], {
      cwd: process.cwd(), stdin: "pipe", stdout: "pipe", stderr: "pipe",
    }));
    children.push(...workers);
    // Keep both owners alive while inspecting their bundles. Dead owners may
    // legitimately be pruned when the other process starts.
    await Promise.all(workers.map(async (child) => {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let output = "";
      try {
        while (!output.includes("READY")) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("Plugin loader exited before signaling readiness.");
          output += decoder.decode(chunk.value, { stream: true });
        }
      } finally {
        reader.releaseLock();
      }
    }));
    const [cacheDirectory] = await readdir(cacheRoot);
    expect(cacheDirectory).toBeDefined();
    const outputs = await readdir(join(cacheRoot, cacheDirectory!));
    expect(outputs).toHaveLength(2);
    expect(new Set(outputs).size).toBe(2);
    for (const child of workers) child.stdin.end();
    expect(await Promise.all(workers.map((child) => child.exited))).toEqual([0, 0]);
  } finally {
    for (const child of children) child.kill();
    await Promise.all(children.map((child) => child.exited));
    await rm(directory, { recursive: true, force: true });
  }
});
