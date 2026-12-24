const { randomUUID } = require("node:crypto");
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

  const explicit = typeof env.VIBEHARNESS_HOME === "string" && env.VIBEHARNESS_HOME.trim()
    ? path.resolve(env.VIBEHARNESS_HOME.trim())
    : undefined;

  const candidates = [
    ...(explicit ? [{ root: explicit, source: "env" }] : []),
    { root: path.join(installRoot, ".vibeharness", "home"), source: "install-dir" },
    { root: path.join(homeDir, ".vibeharness"), source: "home-fallback" },
  ];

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

  const home = chosen.root;
  const dataRoot = path.join(home, "data");
  const vibeHarnessDataDir = path.join(dataRoot, "VibeHarness");
  const userDataDir = path.join(home, "desktop");
  const tempDir = path.join(home, "tmp");
  const cacheDir = path.join(home, "cache");

  await Promise.all([
    mkdir(vibeHarnessDataDir, { recursive: true }),
    mkdir(userDataDir, { recursive: true }),
    mkdir(tempDir, { recursive: true }),
    mkdir(cacheDir, { recursive: true }),
  ]);

  return {
    home,
    source: chosen.source,
    dataRoot,
    vibeHarnessDataDir,
    userDataDir,
    tempDir,
    cacheDir,
  };
}

module.exports = { resolveVibeHarnessHome };
