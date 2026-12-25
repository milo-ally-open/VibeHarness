import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPackageConfig, type PackagePlatform } from "./packageConfig.js";

const projectRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));

async function seedBuilderCache(workspaceCacheDir: string): Promise<void> {
  try {
    const entries = await readdir(workspaceCacheDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const subEntries = await readdir(join(workspaceCacheDir, entry.name)).catch(() => []);
        for (const sub of subEntries) {
          if (sub.endsWith(".lock")) {
            await rm(join(workspaceCacheDir, entry.name, sub), { recursive: true, force: true }).catch(() => undefined);
          }
        }
      }
    }
  } catch {
    // Ignore missing workspace cache dir before mkdir.
  }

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
function resolveElectronBuilderBin(root: string): string {
  const binDir = join(root, "node_modules", ".bin");
  if (process.platform === "win32") {
    const candidates = ["electron-builder.exe", "electron-builder.cmd", "electron-builder"];
    for (const candidate of candidates) {
      const fullPath = join(binDir, candidate);
      if (existsSync(fullPath)) return fullPath;
    }
    return join(binDir, "electron-builder.exe");
  }
  return join(binDir, "electron-builder");
}

function runOrThrow(
  command: string,
  args: string[],
  cwd: string,
  env?: Record<string, string | undefined>,
): void {
  const result = spawnSync(command, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    stdio: "inherit",
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(command),
  });
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status ?? "null"}): ${command} ${args.join(" ")}`);
  }
}

export async function runPlatformPackage(
  platform: PackagePlatform,
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const dryRun = argv.includes("--dry-run");
  const dirOnly = argv.includes("--dir");
  const includeMsi = argv.includes("--msi");
  const skipBuild = argv.includes("--skip-build");

  if (!skipBuild && !dryRun) {
    console.log("[package] Building application & GUI...");
    runOrThrow(process.execPath, ["run", "build"], projectRoot);
  }

  const resourcesDir = join(projectRoot, "build", "package-resources");
  const binDir = join(resourcesDir, "bin");
  await mkdir(binDir, { recursive: true });

  const hostBunName = process.platform === "win32" ? "bun.exe" : "bun";
  const targetBunName = platform === "win" ? "bun.exe" : "bun";
  const stagedBunPath = join(binDir, targetBunName);
  if (targetBunName === hostBunName) {
    await copyFile(process.execPath, stagedBunPath);
  } else if (!dryRun) {
    console.warn(
      `[package] Cross-packaging '${platform}' from '${process.platform}': place '${targetBunName}' in '${binDir}' if bundling runtime.`,
    );
  }

  const config = buildPackageConfig({
    projectRoot,
    platform,
    includeMsi,
    dirOnly,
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
    console.log(`[package] Dry-run config written to ${configPath}`);
    return;
  }

  const builderBin = resolveElectronBuilderBin(projectRoot);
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
  console.log(`[package] Running electron-builder (${platformFlag})...`);
  runOrThrow(builderBin, [platformFlag, "--config", configPath], projectRoot, {
    ELECTRON_BUILDER_CACHE: builderCacheDir,
    ELECTRON_CACHE: process.env.ELECTRON_CACHE || join(cacheRoot, "electron"),
    ELECTRON_BUILDER_BINARIES_MIRROR: process.env.ELECTRON_BUILDER_BINARIES_MIRROR
      || "https://npmmirror.com/mirrors/electron-builder-binaries/",
    TMPDIR: join(cacheRoot, "tmp"),
    TEMP: join(cacheRoot, "tmp"),
    TMP: join(cacheRoot, "tmp"),
  });
}
