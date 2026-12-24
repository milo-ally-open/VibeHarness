import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, expect, test } from "bun:test";

const require = createRequire(import.meta.url);
const { resolveVibeHarnessHome } = require("./vibeharnessHome.cjs") as {
  resolveVibeHarnessHome(options: Record<string, unknown>): Promise<{
    home: string;
    source: string;
    dataRoot: string;
    vibeHarnessDataDir: string;
    userDataDir: string;
    tempDir: string;
    cacheDir: string;
  }>;
};

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("resolveVibeHarnessHome defaults to installRoot/.vibeharness/home and prefers explicit VIBEHARNESS_HOME", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-home-env-"));
  dirs.push(root);
  const installRoot = join(root, "install");

  const defaultResolved = await resolveVibeHarnessHome({
    env: {},
    homeDir: join(root, "user-home"),
    installRoot,
  });
  expect(defaultResolved.source).toBe("install-dir");
  expect(defaultResolved.home).toBe(join(installRoot, ".vibeharness", "home"));

  const explicit = join(root, "custom-home");
  const explicitResolved = await resolveVibeHarnessHome({
    env: { VIBEHARNESS_HOME: explicit },
    homeDir: join(root, "user-home"),
    installRoot,
  });
  expect(explicitResolved.source).toBe("env");
  expect(explicitResolved.home).toBe(explicit);
  expect(explicitResolved.dataRoot).toBe(join(explicit, "data"));
  expect(explicitResolved.vibeHarnessDataDir).toBe(join(explicit, "data", "VibeHarness"));
  expect(explicitResolved.userDataDir).toBe(join(explicit, "desktop"));
  expect(explicitResolved.tempDir).toBe(join(explicit, "tmp"));
  expect(explicitResolved.cacheDir).toBe(join(explicit, "cache"));
});

test("resolveVibeHarnessHome falls back to ~/.vibeharness when installRoot is read-only", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-home-fallback-"));
  dirs.push(root);
  const homeDir = join(root, "user-home");
  const installRoot = join(root, "readonly-install");

  const resolved = await resolveVibeHarnessHome({
    env: {},
    homeDir,
    installRoot,
    probeWritable: async (dir: string) => {
      if (dir.startsWith(installRoot)) {
        throw new Error("EACCES: read-only install dir");
      }
    },
  });

  expect(resolved.source).toBe("home-fallback");
  expect(resolved.home).toBe(join(homeDir, ".vibeharness"));
});
