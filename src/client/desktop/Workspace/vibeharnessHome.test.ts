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

test("resolveVibeHarnessHome prefers explicit VIBEHARNESS_HOME and creates subdirectories", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-home-env-"));
  dirs.push(root);
  const explicit = join(root, "custom-home");

  const resolved = await resolveVibeHarnessHome({
    env: { VIBEHARNESS_HOME: explicit },
    homeDir: join(root, "user-home"),
    projectRoot: join(root, "project"),
  });

  expect(resolved.source).toBe("env");
  expect(resolved.home).toBe(explicit);
  expect(resolved.dataRoot).toBe(join(explicit, "data"));
  expect(resolved.vibeHarnessDataDir).toBe(join(explicit, "data", "VibeHarness"));
  expect(resolved.userDataDir).toBe(join(explicit, "desktop"));
  expect(resolved.tempDir).toBe(join(explicit, "tmp"));
  expect(resolved.cacheDir).toBe(join(explicit, "cache"));
});

test("resolveVibeHarnessHome falls back to workspace cache when ~/.vibeharness is not writable", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-home-fallback-"));
  dirs.push(root);
  const homeDir = join(root, "readonly-home");
  const projectRoot = join(root, "project");

  const resolved = await resolveVibeHarnessHome({
    env: {},
    homeDir,
    projectRoot,
    probeWritable: async (dir: string) => {
      if (dir.startsWith(homeDir)) {
        throw new Error("EPERM: read-only home");
      }
    },
  });

  expect(resolved.source).toBe("workspace-fallback");
  expect(resolved.home).toBe(join(projectRoot, ".vibeharness-cache", "home"));
});
