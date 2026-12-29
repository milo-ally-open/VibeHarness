import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

/** Anchor source paths so Bun does not also discover copied tests under build/. */
export function testTargets(targets: readonly string[]): string[] {
  return (targets.length ? targets : ["src", "scripts", "test"]).map((target) =>
    /^(src|scripts|test)([\\/]|$)/.test(target) ? `./${target}` : target);
}

/** Discover only requested source tests, avoiding build copies and duplicate paths. */
export async function discoverTests(targets: readonly string[]): Promise<string[]> {
  const files = new Set<string>();
  const visit = async (path: string): Promise<void> => {
    const info = await stat(path);
    if (info.isFile()) {
      files.add(resolve(path));
      return;
    }
    if (!info.isDirectory()) return;
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !["node_modules", ".git", "build"].includes(entry.name)) {
        await visit(join(path, entry.name));
      } else if (entry.isFile() && /(?:^|\.)(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
        files.add(resolve(path, entry.name));
      }
    }
  };
  for (const target of targets) await visit(resolve(target));
  return [...files].sort().map((file) => `./${relative(process.cwd(), file).replaceAll("\\", "/")}`);
}

export function testBatches(files: readonly string[], size = 24): string[][] {
  if (!Number.isSafeInteger(size) || size < 1) throw new RangeError("Test batch size must be a positive integer.");
  const batches: string[][] = [];
  for (let index = 0; index < files.length; index += size) batches.push(files.slice(index, index + size));
  return batches;
}

export function testEnvironment(
  root: string,
  environment: NodeJS.ProcessEnv,
  moduleCache: string,
): NodeJS.ProcessEnv {
  // Git hooks, signing, repository overrides and injected config must never
  // redirect a test's Git commands into the developer's repository.
  const inherited = Object.fromEntries(
    Object.entries(environment).filter(([key]) => !key.toUpperCase().startsWith("GIT_")),
  );
  return {
    ...inherited,
    VIBEHARNESS_HOME: join(root, "home"),
    VIBEHARNESS_CONFIG_DIR: join(root, "config"),
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_DATA_HOME: join(root, "data"),
    VIBEHARNESS_MODULE_CACHE_DIR: moduleCache,
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

if (import.meta.main) {
  // Keep test scratch space beside build outputs instead of filling the system drive.
  const scratchParent = resolve("build", "test-temp");
  await mkdir(scratchParent, { recursive: true });
  const temporaryDirectory = await realpath(scratchParent);
  const root = await mkdtemp(join(temporaryDirectory, "vibeharness-test-"));
  const childTemp = join(root, "tmp");
  try {
    await mkdir(join(root, "home"));
    await mkdir(childTemp);
    await writeFile(join(root, "gitconfig"), "", { flag: "wx" });
    // Bundled plugins resolve external packages from the project's node_modules.
    const cacheParent = join(process.cwd(), "node_modules", ".vibeharness-cache");
    await mkdir(cacheParent, { recursive: true });
    const targets = testTargets(process.argv.slice(2));
    const batches = testBatches(await discoverTests(targets));
    if (!batches.length) throw new Error("No test files found in the requested paths.");
    // Bun retains imported modules and server state across tests. Serial batches
    // release that memory and keep each batch's plugin cache independent.
    for (const [index, batch] of batches.entries()) {
      const moduleCache = await mkdtemp(join(cacheParent, "test-"));
      try {
        console.log(`\nTest batch ${index + 1}/${batches.length} (${batch.length} files)`);
        const child = Bun.spawn({
          cmd: [process.execPath, "test", "--timeout=45000", ...batch],
          env: testEnvironment(root, {
            ...process.env,
            TEMP: childTemp,
            TMP: childTemp,
            TMPDIR: childTemp,
          }, moduleCache),
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
        });
        if (await child.exited !== 0) process.exitCode = 1;
      } finally {
        await rm(moduleCache, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
