import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { access, chmod, copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { PackagePlatform } from "../package/packageConfig.js";
import { linuxSandboxArtifact, runtimeArtifacts, type RuntimeArtifact, type RuntimeTarget } from "./toolRuntimeArtifacts.js";

export function packageRuntimeTarget(platform: PackagePlatform, arch: string = process.arch): RuntimeTarget {
  if (arch !== "x64" && arch !== "arm64") throw new Error(`Unsupported runtime architecture: ${arch}`);
  const os = platform === "win" ? "win32" : platform === "mac" ? "darwin" : "linux";
  return `${os}-${arch}`;
}

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { stdio: "inherit", windowsHide: true });
  if (result.status !== 0) throw new Error(`Runtime preparation failed: ${command} (${result.status ?? result.error})`);
}

/** Extract the data member from a Debian ar archive without requiring dpkg on build hosts. */
function debDataArchive(archive: Buffer): Buffer {
  if (archive.subarray(0, 8).toString() !== "!<arch>\n") throw new Error("Invalid Debian archive.");
  for (let offset = 8; offset + 60 <= archive.length;) {
    const header = archive.subarray(offset, offset + 60);
    const name = header.subarray(0, 16).toString().trim().replace(/\/$/, "");
    const size = Number(header.subarray(48, 58).toString().trim());
    if (!Number.isSafeInteger(size) || size < 0 || offset + 60 + size > archive.length) throw new Error("Invalid Debian archive member.");
    if (name === "data.tar.xz") return archive.subarray(offset + 60, offset + 60 + size);
    offset += 60 + size + (size % 2);
  }
  throw new Error("Debian archive has no data.tar.xz member.");
}

async function download(cache: string, key: string, artifact: RuntimeArtifact, progress: (message: string) => void): Promise<string> {
  await mkdir(cache, { recursive: true });
  const file = join(cache, `${key}-${artifact.sha256}.${artifact.url.endsWith(".exe") ? "exe" : "archive"}`);
  const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  if (existsSync(file) && hash(await readFile(file)) === artifact.sha256) {
    progress(`${key}: verified download cache`);
    return file;
  }
  progress(`${key}: downloading ${artifact.url}`);
  const heartbeat = setInterval(() => progress(`${key}: download still running`), 10000);
  try {
  const response = await fetch(artifact.url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`Cannot download ${key}: HTTP ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (hash(data) !== artifact.sha256) throw new Error(`Checksum mismatch for ${key}.`);
  await writeFile(file, data);
  progress(`${key}: verified ${(data.byteLength / 1048576).toFixed(1)} MiB`);
  return file;
  } finally { clearInterval(heartbeat); }
}

export async function prepareToolRuntimes(root: string, platform: PackagePlatform, progress: (message: string) => void = console.info): Promise<string> {
  const target = packageRuntimeTarget(platform, process.env.VIBEHARNESS_PACKAGE_ARCH ?? process.arch);
  const destination = resolve(root, "build/tool-runtimes", target);
  const supplied = process.env.VIBEHARNESS_PREBUILT_TOOL_RUNTIMES;
  if (supplied) {
    const source = resolve(supplied, target);
    await validateToolRuntimes(source, platform);
    return source;
  }
  if (target !== `${process.platform}-${process.arch}`) {
    throw new Error(`Build ${target} on a matching host or supply VIBEHARNESS_PREBUILT_TOOL_RUNTIMES.`);
  }
  const artifacts = runtimeArtifacts(target);
  const sandboxArtifact = linuxSandboxArtifact(target);
  const manifest = JSON.stringify({ target, artifacts, sandboxArtifact }, null, 2);
  try {
    if (await readFile(join(destination, "manifest.json"), "utf8") === manifest) {
      await validateToolRuntimes(destination, platform);
      progress(`Runtime cache verified: ${destination}`);
      return destination;
    }
  } catch {
    // An absent or incomplete cache is rebuilt from the pinned artifacts.
  }
  const cache = resolve(root, "build/tool-runtime-downloads");
  const keys = Object.keys(artifacts) as (keyof typeof artifacts)[];
  const files = Object.fromEntries(await Promise.all(
    keys.map(async (key) => [key, await download(cache, key, artifacts[key], progress)]),
  )) as Record<keyof typeof artifacts, string>;
  const sandboxArchive = sandboxArtifact ? await download(cache, "bubblewrap", sandboxArtifact, progress) : undefined;
  progress(`Extracting runtimes to ${destination}`);
  const staging = destination + ".staging";
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  await mkdir(join(staging, "python"), { recursive: true });
  await mkdir(join(staging, "node"), { recursive: true });
  await mkdir(join(staging, "git"), { recursive: true });
  run("tar", ["-xf", files.python, "-C", join(staging, "python"), "--strip-components=1"]);
  run("tar", ["-xf", files.node, "-C", join(staging, "node"), "--strip-components=1"]);
  const python = join(staging, platform === "win" ? "python/python.exe" : "python/bin/python3");
  const site = join(staging, platform === "win" ? "python/Lib/site-packages" : "python/lib/python3.13/site-packages");
  await mkdir(site, { recursive: true });
  for (const entry of await readdir(site)) {
    if (entry === "pip" || /^pip-[\d.]+\.dist-info$/.test(entry)) await rm(join(site, entry), { recursive: true, force: true });
  }
  run(python, ["-c", "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", files.pip, site]);
  if (target === "win32-x64") run(files.git, ["-y", `-o${join(staging, "git")}`]);
  else run("tar", ["-xf", files.git, "-C", join(staging, "git")]);
  if (sandboxArchive) {
    const unpack = join(staging, "bubblewrap-package");
    await mkdir(unpack);
    const data = join(unpack, "data.tar.xz");
    await writeFile(data, debDataArchive(await readFile(sandboxArchive)));
    run("tar", ["-xJf", data, "-C", unpack]);
    const sandbox = join(staging, "sandbox");
    await mkdir(sandbox);
    await copyFile(join(unpack, "usr/bin/bwrap"), join(sandbox, "bwrap"));
    await chmod(join(sandbox, "bwrap"), 0o755);
    await copyFile(join(unpack, "usr/share/doc/bubblewrap/copyright"), join(sandbox, "COPYRIGHT"));
    await rm(unpack, { recursive: true, force: true });
  }
  await validateToolRuntimes(staging, platform);
  run(python, ["-m", "pip", "--version"]);
  run(join(staging, platform === "win" ? "node/node.exe" : "node/bin/node"), ["--version"]);
  run(join(staging, platform === "win" ? "git/cmd/git.exe" : "git/bin/git"), ["--version"]);
  await writeFile(join(staging, "manifest.json"), manifest);
  await rm(destination, { recursive: true, force: true });
  await rename(staging, destination);
  return destination;
}

export async function validateToolRuntimes(root: string, platform: PackagePlatform): Promise<void> {
  const required = platform === "win"
    ? ["python/python.exe", "node/node.exe", "git/cmd/git.exe", "python/Lib/site-packages/pip/__init__.py"]
    : ["python/bin/python3", "node/bin/node", "git/bin/git", "python/lib/python3.13/site-packages/pip/__init__.py"];
  if (platform === "linux") required.push("sandbox/bwrap", "sandbox/COPYRIGHT");
  for (const file of required) {
    if (!existsSync(join(root, file))) throw new Error(`Missing bundled runtime: ${join(root, file)}`);
  }
  if ((platform === "linux" && process.platform === "linux") || (platform === "mac" && process.platform === "darwin")) {
    for (const file of ["python/bin/python3", "node/bin/node", "git/bin/git", ...(platform === "linux" ? ["sandbox/bwrap"] : [])]) {
      await access(join(root, file), constants.X_OK);
    }
  }
}
