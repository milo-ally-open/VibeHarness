import { join, relative } from "node:path";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import type { createBuildLog } from "../../../build/buildLogging.js";
import { prepareInno } from "./toolchain.js";
import { wrapWindowsInstaller } from "./wrap.js";
import { windowsInstallerName } from "./naming.js";

async function longestRelativePath(root: string) {
  let longest = 0;
  async function visit(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      longest = Math.max(longest, relative(root, path).length);
      if (entry.isDirectory()) await visit(path);
    }
  }
  await visit(root);
  return longest;
}

async function archiveDigest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function buildWindowsInstaller(root: string, output: string, arch: string, log: ReturnType<typeof createBuildLog>, appFingerprint?: string) {
  if (arch !== "x64" && arch !== "arm64") throw new Error(`Unsupported Windows installer architecture: ${arch}`);
  const signCommand = process.env.VIBEHARNESS_INNO_SIGN_COMMAND;
  if (process.env.VIBEHARNESS_REQUIRE_SIGNING === "1" && !signCommand) {
    throw new Error("Signed Windows installers require VIBEHARNESS_INNO_SIGN_COMMAND.");
  }
  const compiler = await prepareInno(root, log);
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version: string };
  const appDir = join(output, arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked");
  const maxRelativePath = await longestRelativePath(appDir);
  log.log(`Longest packaged relative path: ${maxRelativePath} characters`);
  const payloadDir = join(root, "build", "package-resources", "windows-installer", arch);
  await mkdir(payloadDir, { recursive: true });
  const archive = join(payloadDir, "payload.7z");
  const sevenZip = join(root, "node_modules", "7zip-bin", "win", process.arch, "7za.exe");
  const stamp = join(payloadDir, "archive-cache.json");
  let cached = false;
  if (appFingerprint) {
    try {
      const saved = JSON.parse(await readFile(stamp, "utf8")) as { fingerprint: string; digest: string };
      cached = saved.fingerprint === appFingerprint && saved.digest === await archiveDigest(archive);
    } catch { /* Missing or invalid archive. */ }
  }
  if (cached) log.log("Reusing verified Windows application archive.");
  else {
    await rm(stamp, { force: true });
    await rm(archive, { force: true });
    // Inno tracks extracted files for uninstall. Non-solid blocks keep
    // extraction independent and avoid recompressing the archive in Inno.
    await log.run("Create application archive", sevenZip, [
      "a", "-t7z", "-mx=1", "-ms=off", "-mmt=on", "-y", archive, ".",
    ], { cwd: appDir });
    if (appFingerprint) await writeFile(stamp, JSON.stringify({ fingerprint: appFingerprint, digest: await archiveDigest(archive) }));
  }
  await log.run("Inno Setup", compiler, [
    "/Qp", `/DAppVersion=${manifest.version}`, `/DAppDir=${appDir}`,
    `/DAppIcon=${join(root, "resources", "icons", "vibeharness.ico")}`,
    `/DTargetArch=${arch === "x64" ? "x64compatible" : "arm64"}`,
    `/DMaxRelativePath=${maxRelativePath}`,
    `/DArchiveFile=${archive}`,
    `/O${payloadDir}`, "/FVibeHarness-Payload",
    ...(signCommand ? ["/DSignedRelease", `/Srelease=${signCommand}`] : []),
    join(root, "scripts", "package", "win", "installer", "setup.iss"),
  ], { cwd: root });
  const payload = join(payloadDir, "VibeHarness-Payload.exe");
  try {
    await wrapWindowsInstaller(root, payload, join(output, windowsInstallerName(manifest.version, arch)), log);
  } finally {
    // The final installer contains this payload. Keep only the reusable 7z archive.
    await rm(payload, { force: true });
  }
}
