import { existsSync, readdirSync, statSync } from "node:fs";
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPackageConfig, electronBuilderArguments, type PackagePlatform } from "./packageConfig.js";
import { prepareToolRuntimes } from "../runtimes/toolRuntimeProvision.js";
import { createBuildLog } from "../build/buildLogging.js";
import { installerFingerprint, packageFingerprint, readPackageCache, writePackageCache } from "./packageCache.js";
import { buildWindowsInstaller } from "./win/installer/build.js";
import { windowsInstallerName } from "./win/installer/naming.js";

const projectRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)));

async function seedBuilderCache(workspaceCacheDir: string): Promise<void> {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return;
  const hostCacheDir = join(localAppData, "electron-builder", "Cache");
  if (!existsSync(hostCacheDir)) return;
  try {
    const hostEntries = await readdir(hostCacheDir, { withFileTypes: true });
    for (const entry of hostEntries) {
      if (!entry.isDirectory() || entry.name === "downloads") continue;
      const target = join(workspaceCacheDir, entry.name);
      if (existsSync(target)) continue;
      await cp(join(hostCacheDir, entry.name), target, { recursive: true }).catch(() => undefined);
    }
  } catch {
    // Best-effort cache seeding only.
  }
}
export async function runPlatformPackage(
  platform: PackagePlatform,
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const log = createBuildLog(projectRoot, `package-${platform}`);
  try {
    await packageWithLog(platform, argv, log);
  } catch (error) {
    log.log(String(error));
    throw error;
  } finally { await log.close(); }
}

async function packageWithLog(
  platform: PackagePlatform, argv: readonly string[], log: ReturnType<typeof createBuildLog>,
): Promise<void> {
  const dryRun = argv.includes("--dry-run");
  const dirOnly = argv.includes("--dir");
  const includeMsi = argv.includes("--msi");
  const installSmoke = platform === "win" && !dirOnly && !argv.includes("--skip-install-smoke");
  const skipBuild = argv.includes("--skip-build");

  if (!skipBuild && !dryRun) {
    await log.run("Application build", process.execPath, ["run", "build"], { cwd: projectRoot });
  }

  const resourcesDir = join(projectRoot, "build", "package-resources");
  const binDir = join(resourcesDir, "bin");
  await mkdir(binDir, { recursive: true });

  const targetArch = process.env.VIBEHARNESS_PACKAGE_ARCH ?? process.arch;
  const targetBunName = platform === "win" ? "bun.exe" : "bun";
  const stagedBunPath = join(binDir, targetBunName);
  const targetPlatform = platform === "win" ? "win32" : platform === "mac" ? "darwin" : "linux";
  const bunSource = process.env.VIBEHARNESS_PACKAGE_BUN;
  if (bunSource || (targetPlatform === process.platform && targetArch === process.arch)) {
    await copyFile(bunSource ?? process.execPath, stagedBunPath);
  } else if (!dryRun) {
    throw new Error("Cross-packaging requires VIBEHARNESS_PACKAGE_BUN pointing to the target Bun executable.");
  }

  log.log(`Preparing bundled runtimes for ${platform}-${targetArch}`);
  const toolRuntimesDirectory = dryRun ? undefined : await prepareToolRuntimes(projectRoot, platform, log.log);
  const config = buildPackageConfig({
    projectRoot,
    platform,
    includeMsi,
    dirOnly,
    arch: targetArch,
    signedRelease: process.env.VIBEHARNESS_REQUIRE_SIGNING === "1",
    windowsSigning: Boolean(process.env.CSC_LINK || process.env.WIN_CSC_LINK || process.env.CSC_NAME || process.env.WIN_CSC_NAME),
    ...(process.env.VIBEHARNESS_PACKAGE_OUTPUT ? { outputDir: process.env.VIBEHARNESS_PACKAGE_OUTPUT } : {}),
    ...(toolRuntimesDirectory ? { toolRuntimesDirectory } : {}),
  });
  const localElectronDist = join(projectRoot, "node_modules", "electron", "dist");
  if (
    platform === (process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux")
    && existsSync(localElectronDist)
  ) {
    config.electronDist = localElectronDist;
  }
  const configPath = join(resourcesDir, `electron-builder.${platform}.json`);
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

  if (dryRun) {
    log.log(`Dry-run config written to ${configPath}`);
    return;
  }

  const builderBin = join(projectRoot, "node_modules", "electron-builder", "cli.js");
  const platformFlag = platform === "win" ? "--win" : platform === "mac" ? "--mac" : "--linux";
  const cacheRoot = join(resourcesDir, "cache");
  const builderCacheDir = process.env.ELECTRON_BUILDER_CACHE || join(cacheRoot, "electron-builder");
  await mkdir(builderCacheDir, { recursive: true });
  await mkdir(join(cacheRoot, "electron"), { recursive: true });
  await mkdir(join(cacheRoot, "tmp"), { recursive: true });
  // Prevent Node from inheriting the root package.json's "type": "module"
  // when executing CommonJS toolsets (such as icons-bundle/icon-tool.js) inside cache/.
  await writeFile(join(cacheRoot, "package.json"), '{\n  "type": "commonjs"\n}\n', "utf8");
  await seedBuilderCache(builderCacheDir);
  const outputDirectory = resolve(projectRoot, process.env.VIBEHARNESS_PACKAGE_OUTPUT ?? "dist/installers");
  const compression = process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL || "1";
  const stamp = join(resourcesDir, "cache", `installer-${platform}-${targetArch}.json`);
  const signing = config.forceCodeSigning || process.env.VIBEHARNESS_INNO_SIGN_COMMAND || process.env.CSC_LINK || process.env.WIN_CSC_LINK
    || process.env.CSC_NAME || process.env.WIN_CSC_NAME || process.env.CSC_IDENTITY_AUTO_DISCOVERY !== "false" && platform === "mac";
  const cacheEnabled = !dirOnly && !signing && !process.env.VIBEHARNESS_PREBUILT_TOOL_RUNTIMES
    && process.env.VIBEHARNESS_DISABLE_PACKAGE_CACHE !== "1";
  let fingerprint: string | undefined;
  let appFingerprint: string | undefined;
  let cacheHit = false;
  if (cacheEnabled && toolRuntimesDirectory) {
    log.log("Fingerprinting package inputs and installed dependencies");
    appFingerprint = await packageFingerprint(projectRoot, toolRuntimesDirectory, {
      config, targetArch, platform, compression, includeMsi, bun: process.versions.bun,
    });
    fingerprint = await installerFingerprint(projectRoot, appFingerprint, platform);
    const unpacked = platform === "win" ? (targetArch === "arm64" ? "win-arm64-unpacked" : "win-unpacked")
      : platform === "mac" ? (targetArch === "arm64" ? "mac-arm64" : "mac")
      : (targetArch === "arm64" ? "linux-arm64-unpacked" : "linux-unpacked");
    cacheHit = existsSync(join(outputDirectory, unpacked))
      && await readPackageCache(stamp, outputDirectory, platform, includeMsi, fingerprint);
    log.log(`Installer cache ${cacheHit ? "verified hit" : "miss"}`);
    if (!cacheHit) await rm(stamp, { force: true });
  }
  if (!cacheHit) {
  log.log(`Packaging ${platformFlag} ${targetArch}`);
  const archiveProgress = () => {
    try {
      return readdirSync(outputDirectory).filter(name => name.endsWith(".nsis.7z") || name.endsWith(".nsis.zip")).map(name => {
        const size = statSync(join(outputDirectory, name)).size;
        return `${name}: ${(size / 1048576).toFixed(1)} MiB written`;
      }).join(", ");
    } catch { return ""; }
  };
  const stageStamp = join(resourcesDir, "cache", `windows-stage-${targetArch}.sha256`);
  const stageDir = join(outputDirectory, targetArch === "arm64" ? "win-arm64-unpacked" : "win-unpacked");
  const stageHit = platform === "win" && !!appFingerprint &&
    existsSync(join(stageDir, "VibeHarness.exe")) &&
    await readFile(stageStamp, "utf8").catch(() => "") === appFingerprint;
  if (stageHit) log.log("Reusing verified Windows application staging directory.");
  else {
  if (platform === "win") await rm(stageStamp, { force: true });
  await log.run("Electron builder", process.execPath, electronBuilderArguments(builderBin, platformFlag, targetArch, configPath), { cwd: projectRoot, progress: archiveProgress, env: {
    ...process.env,
    ELECTRON_BUILDER_CACHE: builderCacheDir,
    ELECTRON_CACHE: process.env.ELECTRON_CACHE || join(cacheRoot, "electron"),
    // electron-builder otherwise uses 7-Zip level 9 even for normal compression.
    // Level 1 uses fast, lossless compression. Release builds can request a higher level.
    ELECTRON_BUILDER_COMPRESSION_LEVEL: compression,
    ELECTRON_BUILDER_BINARIES_MIRROR: process.env.ELECTRON_BUILDER_BINARIES_MIRROR
      || "https://npmmirror.com/mirrors/electron-builder-binaries/",
    TMPDIR: join(cacheRoot, "tmp"),
    TEMP: join(cacheRoot, "tmp"),
    TMP: join(cacheRoot, "tmp"),
  } });
  if (platform === "win" && appFingerprint) {
    await mkdir(dirname(stageStamp), { recursive: true });
    await writeFile(stageStamp, appFingerprint);
  }
  }
    if (platform === "win" && !dirOnly) {
      await buildWindowsInstaller(projectRoot, outputDirectory, targetArch, log, appFingerprint);
    }
  }
  if (!dirOnly) {
    if (targetPlatform === process.platform && targetArch === process.arch) {
      await log.run("Bundled runtime verification", process.execPath, [
        "./scripts/runtimes/verifyToolRuntimes.ts", process.env.VIBEHARNESS_PACKAGE_OUTPUT ?? "dist/installers",
      ], { cwd: projectRoot });
    } else {
      log.log("Runtime execution verification requires a matching target host.");
    }
    await log.run("Package verification", process.execPath, [
      "./scripts/package/verifyDesktopPackage.ts", process.env.VIBEHARNESS_PACKAGE_OUTPUT ?? "dist/installers", platform, targetArch,
    ], { cwd: projectRoot });
    if (platform === "win" && targetPlatform === process.platform && targetArch === process.arch) {
      const unpackedDirectory = targetArch === "arm64" ? "win-arm64-unpacked" : "win-unpacked";
      await log.run("Packaged desktop startup verification", process.execPath, [
        "./scripts/package/win/startupSmoke.ts",
        join(outputDirectory, unpackedDirectory, "VibeHarness.exe"),
      ], { cwd: projectRoot });
    }
    await log.run("Installer verification", process.execPath, [
      "./scripts/package/verifyInstaller.ts", process.env.VIBEHARNESS_PACKAGE_OUTPUT ?? "dist/installers", platform,
    ], { cwd: projectRoot });
    if (platform === "win" && installSmoke) {
      const version = JSON.parse(await Bun.file(join(projectRoot, "package.json")).text()).version;
      await log.run("Installed application verification", process.execPath, [
        "./scripts/package/win/installer/smoke.ts", outputDirectory,
        join(outputDirectory, windowsInstallerName(version, targetArch)),
      ], { cwd: projectRoot });
    }
    if (fingerprint && !cacheHit) await writePackageCache(stamp, outputDirectory, platform, includeMsi, fingerprint);
  }
  log.log("Packaging completed.");
}
