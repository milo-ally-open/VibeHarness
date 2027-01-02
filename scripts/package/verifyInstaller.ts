import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { isWindowsInstaller } from "./win/installer/naming.js";

type InstallerPlatform = "win" | "mac" | "linux";

interface InstallerMetadataEntry {
  file?: string;
  sha512?: string;
  size?: number;
}

function unquoteYamlScalar(value: string) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith("\"") && trimmed.endsWith("\""))
    || (trimmed.startsWith("'") && trimmed.endsWith("'")))) return trimmed.slice(1, -1);
  return trimmed;
}

function metadataFileName(value: string) {
  const path = unquoteYamlScalar(value).split(/[?#]/, 1)[0] ?? "";
  let decoded = path;
  try { decoded = decodeURIComponent(path); } catch { /* Keep a malformed escape sequence literal. */ }
  return basename(decoded.replaceAll("\\", "/"));
}

/** Read the file entries emitted by electron-builder's latest*.yml metadata. */
function parseInstallerMetadata(metadata: string): InstallerMetadataEntry[] {
  const entries: InstallerMetadataEntry[] = [];
  let inFiles = false;
  let currentFile: InstallerMetadataEntry | undefined;
  let topLevel: InstallerMetadataEntry | undefined;

  for (const line of metadata.split(/\r?\n/)) {
    if (/^files:\s*$/.test(line)) {
      inFiles = true;
      currentFile = undefined;
      continue;
    }
    if (inFiles && /^\S/.test(line)) {
      if (currentFile) entries.push(currentFile);
      currentFile = undefined;
      inFiles = false;
    }

    if (inFiles) {
      const item = /^\s*-\s+(?:url|path):\s*(.+?)\s*$/.exec(line);
      if (item) {
        if (currentFile) entries.push(currentFile);
        currentFile = { file: metadataFileName(item[1]!) };
        continue;
      }
      const property = /^\s+(url|path|sha512|size):\s*(.*?)\s*$/.exec(line);
      if (property && currentFile) {
        if (property[1] === "url" || property[1] === "path") currentFile.file = metadataFileName(property[2]!);
        if (property[1] === "sha512") currentFile.sha512 = unquoteYamlScalar(property[2]!);
        if (property[1] === "size") currentFile.size = Number(unquoteYamlScalar(property[2]!));
      }
      continue;
    }

    const property = /^(path|url|sha512|size):\s*(.*?)\s*$/.exec(line);
    if (property) {
      topLevel ??= {};
      if (property[1] === "url" || property[1] === "path") topLevel.file = metadataFileName(property[2]!);
      if (property[1] === "sha512") topLevel.sha512 = unquoteYamlScalar(property[2]!);
      if (property[1] === "size") topLevel.size = Number(unquoteYamlScalar(property[2]!));
    }
  }

  if (currentFile) entries.push(currentFile);
  if (topLevel) entries.push(topLevel);
  return entries;
}

async function fileSha512(path: string) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("base64");
}

/** Validate platform installer files and, when present, their updater metadata. */
export async function verifyInstallerOutput(outputPath: string, platform: InstallerPlatform) {
  const output = resolve(outputPath);
  const extensions = platform === "win" ? [".exe"] : platform === "mac" ? [".dmg", ".zip"] : [".AppImage", ".deb"];
  const files = await readdir(output);
  const metadataName = platform === "win" ? "latest.yml" : platform === "mac" ? "latest-mac.yml" : "latest-linux.yml";
  const metadataPath = join(output, metadataName);
  const metadataEntries = files.includes(metadataName)
    ? parseInstallerMetadata(await readFile(metadataPath, "utf8"))
    : undefined;

  for (const extension of extensions) {
    const matches = files.filter(file => file.endsWith(extension) && !file.endsWith(".blockmap")
      && (platform !== "win" || isWindowsInstaller(file)));
    if (!matches.length) throw new Error(`Missing ${extension} installer in ${output}`);
    for (const file of matches) {
      const path = join(output, file);
      const size = (await stat(path)).size;
      if (size < 1024 * 1024) throw new Error(`Installer is unexpectedly small: ${path}`);
      const digest = await fileSha512(path);
      if (metadataEntries) {
        const entry = metadataEntries.find(candidate => candidate.file === file);
        if (!entry || entry.sha512 !== digest || (entry.size !== undefined && entry.size !== size)) {
          throw new Error(`Installer checksum or size differs from ${metadataName}: ${file}`);
        }
      }
      console.log(`${file}: ${size} bytes, sha512 ${digest}`);
    }
  }
}

if (import.meta.main) {
  const platform = process.argv[3];
  if (platform !== "win" && platform !== "mac" && platform !== "linux") {
    throw new Error(`Unsupported installer platform: ${platform ?? "(missing)"}`);
  }
  await verifyInstallerOutput(process.argv[2] ?? "dist/installers", platform);
}
