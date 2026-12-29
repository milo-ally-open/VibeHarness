const { randomUUID } = require("node:crypto");
const { closeSync, mkdirSync, openSync, unlinkSync, writeFileSync } = require("node:fs");
const { mkdir, open, unlink } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function defaultProbeWritable(directory) {
  await mkdir(directory, { recursive: true });
  const probe = path.join(directory, `.vibeharness-write-${process.pid}-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(probe, "wx");
    await handle.writeFile("ok", "utf8");
  } finally {
    await handle?.close().catch(() => undefined);
    await unlink(probe).catch(() => undefined);
  }
}

function homeCandidates(env, homeDir, installRoot) {
  const explicit = typeof env.VIBEHARNESS_HOME === "string" && env.VIBEHARNESS_HOME.trim()
    ? path.resolve(env.VIBEHARNESS_HOME.trim()) : undefined;
  return [
    ...(explicit ? [{ root: explicit, source: "env" }] : []),
    { root: path.join(installRoot, ".vibeharness", "home"), source: "install-dir" },
    { root: path.join(homeDir, ".vibeharness"), source: "home-fallback" },
  ];
}

function homeLayout(chosen) {
  const home = chosen.root;
  const dataRoot = path.join(home, "data");
  return {
    home, source: chosen.source, dataRoot,
    vibeHarnessDataDir: path.join(dataRoot, "VibeHarness"),
    userDataDir: path.join(home, "desktop"),
    tempDir: path.join(home, "tmp"),
    cacheDir: path.join(home, "cache"),
  };
}

/** Chromium needs its paths before Electron emits ready. */
function resolveVibeHarnessHomeSync(options = {}) {
  const env = options.env || process.env;
  const homeDir = options.homeDir || os.homedir();
  const installRoot = path.resolve(options.installRoot || options.projectRoot || process.cwd());
  const candidates = homeCandidates(env, homeDir, installRoot);
  let chosen = candidates[candidates.length - 1];
  for (const candidate of candidates) {
    const probe = path.join(candidate.root, `.vibeharness-write-${process.pid}-${randomUUID()}.tmp`);
    let fd;
    try {
      mkdirSync(candidate.root, { recursive: true });
      fd = openSync(probe, "wx");
      writeFileSync(fd, "ok");
      chosen = candidate;
      break;
    } catch {
      // Try the next writable location.
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
        try { unlinkSync(probe); } catch { /* Best effort cleanup. */ }
      }
    }
  }
  const layout = homeLayout(chosen);
  for (const directory of [layout.vibeHarnessDataDir, layout.userDataDir, layout.tempDir, layout.cacheDir]) {
    mkdirSync(directory, { recursive: true });
  }
  return layout;
}

function configureDesktopChromiumPaths(app, options) {
  const previousUserData = app.getPath("userData");
  const layout = resolveVibeHarnessHomeSync(options);
  app.setPath("userData", layout.userDataDir);
  app.setPath("sessionData", layout.userDataDir);
  // Keep Chromium's network cache bounded even when the home directory is on
  // the system drive. Respect an explicit launch-time override.
  if (app.commandLine && !app.commandLine.hasSwitch("disk-cache-size")) {
    app.commandLine.appendSwitch("disk-cache-size", String(64 * 1024 * 1024));
  }
  return { previousUserData, layout };
}

/**
 * Resolve a single writable VIBEHARNESS_HOME root.
 * Order:
 * 1. Explicit env.VIBEHARNESS_HOME (if writable)
 * 2. Portable install/project directory: <installRoot>/.vibeharness/home (keeps C: drive clean)
 * 3. User home fallback: ~/.vibeharness (if install dir is read-only)
 */
async function resolveVibeHarnessHome(options = {}) {
  const env = options.env || process.env;
  const homeDir = options.homeDir || os.homedir();
  const installRoot = path.resolve(options.installRoot || options.projectRoot || process.cwd());
  const probeWritable = options.probeWritable || defaultProbeWritable;

  const candidates = homeCandidates(env, homeDir, installRoot);

  let chosen = candidates[candidates.length - 1];
  for (const candidate of candidates) {
    try {
      await probeWritable(candidate.root);
      chosen = candidate;
      break;
    } catch {
      // Try next writable candidate
    }
  }

  const layout = homeLayout(chosen);

  await Promise.all([
    mkdir(layout.vibeHarnessDataDir, { recursive: true }),
    mkdir(layout.userDataDir, { recursive: true }),
    mkdir(layout.tempDir, { recursive: true }),
    mkdir(layout.cacheDir, { recursive: true }),
  ]);

  return layout;
}

module.exports = { configureDesktopChromiumPaths, resolveVibeHarnessHome, resolveVibeHarnessHomeSync };
