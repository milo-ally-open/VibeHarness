import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { createBuildLog } from "../../../build/buildLogging.js";

// Release hashes are pinned so packaging never executes an unverified download.
const tools = [
  {
    name: "inno.exe",
    url: "https://github.com/jrsoftware/issrc/releases/download/is-6_7_3/innosetup-6.7.3.exe",
    sha256: "9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732",
  },
  {
    name: "innounp.zip",
    url: "https://raw.githubusercontent.com/jrathlev/InnoUnpacker-Windows-GUI/07ee3b1a05a26fa27a0efe110fe78dfa72c06c71/innounp-2/bin/innounp-270.zip",
    sha256: "d5514cac741f12ca94f642eacd30d514d820dce016e4d016325413df472c34ea",
  },
] as const;

export async function prepareInno(root: string, log: ReturnType<typeof createBuildLog>) {
  const directory = join(root, "build", "package-resources", "inno-toolchain");
  await mkdir(directory, { recursive: true });
  for (const tool of tools) {
    const path = join(directory, tool.name);
    const valid = existsSync(path) && createHash("sha256").update(await readFile(path)).digest("hex") === tool.sha256;
    if (valid) continue;
    log.log(`Downloading pinned ${tool.name}`);
    const response = await fetch(tool.url);
    if (!response.ok) throw new Error(`Download failed: ${tool.url} (${response.status})`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== tool.sha256) throw new Error(`Invalid SHA256 for ${tool.name}`);
    await writeFile(path, bytes);
  }
  const compiler = join(directory, "compiler", "{app}", "ISCC.exe");
  if (!existsSync(compiler)) {
    const unpacker = join(directory, "unpacker");
    await mkdir(unpacker, { recursive: true });
    await log.run("Extract Inno unpacker", "tar.exe", ["-xf", join(directory, "innounp.zip"), "-C", unpacker], { cwd: root });
    await log.run("Extract Inno compiler", join(unpacker, "innounp.exe"),
      ["-x", "-y", `-d${join(directory, "compiler")}`, join(directory, "inno.exe")], { cwd: root });
  }
  if (!existsSync(compiler)) throw new Error("Inno Setup compiler was not extracted.");
  return compiler;
}
