import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isWindowsInstaller } from "./win/installer/naming.js";

const output = resolve(process.argv[2] ?? "dist/installers");
const platform = process.argv[3];
const extensions = platform === "win" ? [".exe"] : platform === "mac" ? [".dmg", ".zip"] : [".AppImage", ".deb"];
const files = await readdir(output);
for (const extension of extensions) {
  const matches = files.filter(file => file.endsWith(extension) && !file.endsWith(".blockmap")
    && (platform !== "win" || isWindowsInstaller(file)));
  if (!matches.length) throw new Error(`Missing ${extension} installer in ${output}`);
  for (const file of matches) {
    const path = join(output, file);
    const size = (await stat(path)).size;
    if (size < 1024 * 1024) throw new Error(`Installer is unexpectedly small: ${path}`);
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const digest = hash.digest("base64");
    const metadataName = platform === "win" ? "latest.yml" : platform === "mac" ? "latest-mac.yml" : "latest-linux.yml";
    if (platform !== "win" && files.includes(metadataName)) {
      const metadata = await readFile(join(output, metadataName), "utf8");
      // A platform may publish several formats with distinct checksums.
      if (platform === "win" && (!metadata.includes(`sha512: ${digest}`)
        || (/^\s+size:/m.test(metadata) && !metadata.includes(`size: ${size}`)))) {
        throw new Error(`Installer checksum or size differs from ${metadataName}: ${file}`);
      }
    }
    console.log(`${file}: ${size} bytes, sha512 ${digest}`);
  }
}
