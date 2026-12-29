import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Hash every generated file so incomplete or modified bundles cannot be reused. */
async function guiOutputDigest(directory: string): Promise<string> {
  if (!existsSync(join(directory, "index.html"))) throw new Error("GUI output is missing.");
  const files: { path: string; name: string }[] = [];
  async function walk(path: string, prefix: string): Promise<void> {
    const entries = await readdir(path, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child, name);
      else if (entry.isFile()) files.push({ path: child, name });
      else throw new Error(`Unsupported GUI output: ${name}`);
    }
  }
  await walk(directory, "");
  const hash = createHash("sha256");
  for (let index = 0; index < files.length; index += 32) {
    const batch = files.slice(index, index + 32);
    const contents = await Promise.all(batch.map(file => readFile(file.path)));
    for (let i = 0; i < batch.length; i++) {
      hash.update(batch[i]!.name).update("\0").update(createHash("sha256").update(contents[i]!).digest());
    }
  }
  return hash.digest("hex");
}

export async function hasValidGuiBuildCache(stamp: string, output: string, fingerprint: string): Promise<boolean> {
  try {
    const saved = JSON.parse(await readFile(stamp, "utf8")) as { fingerprint: string; outputDigest: string };
    return saved.fingerprint === fingerprint && saved.outputDigest === await guiOutputDigest(output);
  } catch {
    return false;
  }
}

export async function invalidateGuiBuildCache(stamp: string): Promise<void> {
  await rm(stamp, { force: true });
}

export async function writeGuiBuildCache(stamp: string, output: string, fingerprint: string): Promise<void> {
  const outputDigest = await guiOutputDigest(output);
  await mkdir(dirname(stamp), { recursive: true });
  await writeFile(stamp, JSON.stringify({ fingerprint, outputDigest }));
}
