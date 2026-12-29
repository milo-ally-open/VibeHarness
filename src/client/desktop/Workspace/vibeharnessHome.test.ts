import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, expect, test } from "bun:test";

const require = createRequire(import.meta.url);
type HomeLayout = {
  home: string;
  source: string;
  dataRoot: string;
  vibeHarnessDataDir: string;
  userDataDir: string;
  tempDir: string;
  cacheDir: string;
};
const { resolveVibeHarnessHome, resolveVibeHarnessHomeSync, configureDesktopChromiumPaths } = require("./vibeharnessHome.cjs") as {
  resolveVibeHarnessHomeSync(options: Record<string, unknown>): HomeLayout;
  configureDesktopChromiumPaths(app: {
    getPath(name: string): string;
    setPath(name: string, value: string): void;
    commandLine?: { hasSwitch(name: string): boolean; appendSwitch(name: string, value: string): void };
  }, options: Record<string, unknown>): { previousUserData: string; layout: HomeLayout };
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

test("configure Chromium paths synchronously in an existing writable desktop directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-chromium-paths-"));
  dirs.push(root);
  const options = { env: { VIBEHARNESS_HOME: join(root, "custom") }, installRoot: root, homeDir: root };
  const calls: [string, string][] = [];
  const switches: [string, string][] = [];
  const configured = configureDesktopChromiumPaths({
    getPath: () => join(root, "old"),
    commandLine: {
      hasSwitch: () => false,
      appendSwitch: (name: string, value: string) => switches.push([name, value]),
    },
    setPath: (name, value) => {
      expect(existsSync(value)).toBe(true);
      calls.push([name, value]);
    },
  }, options);
  expect(configured.previousUserData).toBe(join(root, "old"));
  expect(calls).toEqual([["userData", join(root, "custom", "desktop")], ["sessionData", join(root, "custom", "desktop")]]);
  expect(switches).toEqual([["disk-cache-size", String(64 * 1024 * 1024)]]);
  expect(configured.layout).toEqual(await resolveVibeHarnessHome(options));
  expect((await readdir(configured.layout.home)).some((name) => name.startsWith(".vibeharness-write-"))).toBe(false);
});

test("synchronous home resolution skips an unwritable candidate", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-chromium-fallback-"));
  dirs.push(root);
  const invalidHome = join(root, "file");
  await writeFile(invalidHome, "not a directory");
  const options = { env: { VIBEHARNESS_HOME: invalidHome }, installRoot: join(root, "install"), homeDir: root };
  const layout = resolveVibeHarnessHomeSync(options);
  expect(layout.source).toBe("install-dir");
  expect(layout).toEqual(await resolveVibeHarnessHome(options));
});
