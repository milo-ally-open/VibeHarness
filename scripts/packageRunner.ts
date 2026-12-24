import { spawnSync } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPackageConfig, type PackagePlatform } from "./packageConfig.js";

const projectRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));

function runOrThrow(command: string, args: string[], cwd: string): void {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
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
  const configPath = join(resourcesDir, `electron-builder.${platform}.json`);
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

  if (dryRun) {
    console.log(`[package] Dry-run config written to ${configPath}`);
    return;
  }

  const builderBin = join(
    projectRoot,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "electron-builder.cmd" : "electron-builder",
  );
  const platformFlag = platform === "win" ? "--win" : platform === "mac" ? "--mac" : "--linux";
  console.log(`[package] Running electron-builder (${platformFlag})...`);
  runOrThrow(builderBin, [platformFlag, "--config", configPath], projectRoot);
}
