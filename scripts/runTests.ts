import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  // Windows runners may expose TEMP through an 8.3 alias. Tests compare paths
  // returned by realpath, so give child processes a canonical temp directory.
  const temporaryDirectory = await realpath(tmpdir());
  const root = await mkdtemp(join(temporaryDirectory, "vibeharness-test-"));
  let moduleCache: string | undefined;
  try {
    await mkdir(join(root, "home"));
    await writeFile(join(root, "gitconfig"), "", { flag: "wx" });
    // Bundled plugins resolve external packages from the project's node_modules.
    const cacheParent = join(process.cwd(), "node_modules", ".vibeharness-cache");
    await mkdir(cacheParent, { recursive: true });
    moduleCache = await mkdtemp(join(cacheParent, "test-"));
    const targets = process.argv.slice(2);
    const child = Bun.spawn({
      cmd: [process.execPath, "test", "--timeout=45000", ...targets],
      env: testEnvironment(root, {
        ...process.env,
        TEMP: temporaryDirectory,
        TMP: temporaryDirectory,
        TMPDIR: temporaryDirectory,
      }, moduleCache),
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    process.exitCode = await child.exited;
  } finally {
    try {
      if (moduleCache) await rm(moduleCache, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}
