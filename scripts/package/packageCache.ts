import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, readdir, readlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PackagePlatform } from "./packageConfig.js";
import { isWindowsInstaller } from "./win/installer/naming.js";

async function digestFile(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Hash application inputs and the installed dependency inventory before reusing an installer. */
export async function packageFingerprint(root: string, runtimeDirectory: string, settings: unknown) {
  const hash = createHash("sha256").update(JSON.stringify(settings));
  const files: { path: string; name: string; link: boolean }[] = [];
  async function walk(directory: string, label: string) {
    if (!existsSync(directory)) throw new Error(`Package input missing: ${directory}`);
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
    for (const entry of entries) {
      if ([".git", "node_modules", "dist"].includes(entry.name)) continue;
      const path = join(directory, entry.name);
      const name = `${label}/${entry.name}`;
      if (entry.isSymbolicLink()) files.push({ path, name, link: true });
      else if (entry.isDirectory()) await walk(path, name);
      else if (entry.isFile()) files.push({ path, name, link: false });
    }
  }
  for (const [path, label] of [
    [join(root, "src"), "src"], [join(root, "resources"), "resources"],
    [join(root, "build/gui"), "gui"], [join(root, "build/package-resources/bin"), "bundled-bun"],
  ]) await walk(path!, label!);
  for (let index = 0; index < files.length; index += 32) {
    const batch = files.slice(index, index + 32);
    const values = await Promise.all(batch.map(file => file.link
      ? readlink(file.path) : Bun.file(file.path).arrayBuffer()));
    for (let i = 0; i < batch.length; i++) {
      hash.update(batch[i]!.name).update("\0");
      const value = values[i]!;
      hash.update(typeof value === "string" ? value : createHash("sha256").update(Buffer.from(value)).digest());
      hash.update("\0");
    }
  }
  // The frozen lockfile identifies installed dependencies. Include the installed
  // package names and link targets to detect installation changes without
  // traversing hundreds of thousands of dependency files on every build.
  for (const directory of [join(root, "node_modules"), join(root, "node_modules", ".bun")]) {
    if (!existsSync(directory)) continue;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      hash.update(directory).update("\0").update(entry.name).update("\0");
      if (entry.isSymbolicLink()) hash.update(await readlink(join(directory, entry.name)));
    }
  }
  // Provisioned runtimes are pinned by the manifest and checked separately.
  hash.update(await digestFile(join(runtimeDirectory, "manifest.json")));
  for (const path of ["package.json", "bun.lock", "scripts/package/packageConfig.ts", "scripts/package/packageRunner.ts",
    "scripts/package/packageCache.ts", "scripts/package/mac/afterPack.cjs"]) hash.update(path).update(await digestFile(join(root, path)));
  return hash.digest("hex");
}

/** Installer-only changes should not invalidate the Electron staging directory. */
export async function installerFingerprint(root: string, appFingerprint: string, platform: PackagePlatform) {
  const hash = createHash("sha256").update(appFingerprint);
  if (platform === "win") {
    for (const file of ["build.ts", "toolchain.ts", "setup.iss", "wrap.ts", "bootstrap.cs", "naming.ts"]) {
      const path = `scripts/package/win/installer/${file}`;
      hash.update(path).update(await digestFile(join(root, path)));
    }
  }
  return hash.digest("hex");
}

function installerFile(name: string, platform: PackagePlatform, msi: boolean) {
  return platform === "win" ? isWindowsInstaller(name) || (msi && name.endsWith(".msi"))
    : platform === "mac" ? name.endsWith(".dmg") || name.endsWith(".zip")
    : name.endsWith(".AppImage") || name.endsWith(".deb");
}

export async function readPackageCache(stamp: string, output: string, platform: PackagePlatform, msi: boolean, fingerprint: string) {
  try {
    const saved = JSON.parse(await readFile(stamp, "utf8")) as { fingerprint: string; files: Record<string, string> };
    if (saved.fingerprint !== fingerprint || !Object.keys(saved.files).length) return false;
    for (const [name, digest] of Object.entries(saved.files)) {
      if (!installerFile(name, platform, msi) || await digestFile(join(output, name)) !== digest) return false;
    }
    return true;
  } catch { return false; }
}

export async function writePackageCache(stamp: string, output: string, platform: PackagePlatform, msi: boolean, fingerprint: string) {
  const names = (await readdir(output)).filter(name => installerFile(name, platform, msi));
  if (!names.length) throw new Error("No installers available to cache.");
  const files: Record<string, string> = {};
  for (const name of names) files[name] = await digestFile(join(output, name));
  await mkdir(dirname(stamp), { recursive: true });
  await writeFile(stamp, JSON.stringify({ fingerprint, files }));
}
