import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function testEnvironment(
  root: string,
  environment: NodeJS.ProcessEnv,
  moduleCache: string,
): NodeJS.ProcessEnv {
  return {
    ...environment,
    VIBEHARNESS_HOME: join(root, "home"),
    VIBEHARNESS_CONFIG_DIR: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    VIBEHARNESS_MODULE_CACHE_DIR: moduleCache,
  };
}

if (import.meta.main) {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-test-"));
  let moduleCache: string | undefined;
  try {
    await mkdir(join(root, "home"));
    // Bundled plugins resolve external packages from the project's node_modules.
    const cacheParent = join(process.cwd(), "node_modules", ".vibeharness-cache");
    await mkdir(cacheParent, { recursive: true });
    moduleCache = await mkdtemp(join(cacheParent, "test-"));
    const targets = process.argv.slice(2);
    const child = Bun.spawn({
      cmd: [process.execPath, "test", "--timeout=45000", ...targets],
      env: testEnvironment(root, process.env, moduleCache),
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    process.exitCode = await child.exited;
  } finally {
    if (moduleCache) await rm(moduleCache, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
