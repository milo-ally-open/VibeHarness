import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { ensurePtyHelper } = require("../../scripts/package/mac/afterPack.cjs") as {
  ensurePtyHelper(app: string, arch: string, source: string): void;
};

test("macOS packaging places an executable pty helper beside the selected native module", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-mac-pty-"));
  const app = join(root, "app");
  const source = join(root, "source");
  const release = join(app, "node_modules", "node-pty", "build", "Release");
  const prebuild = join(source, "prebuilds", "darwin-arm64");
  const packagedPrebuild = join(app, "node_modules", "node-pty", "prebuilds", "darwin-arm64");
  try {
    await Promise.all([mkdir(release, { recursive: true }), mkdir(prebuild, { recursive: true }),
      mkdir(packagedPrebuild, { recursive: true })]);
    await writeFile(join(release, "pty.node"), "native");
    await writeFile(join(packagedPrebuild, "pty.node"), "prebuilt");
    await writeFile(join(prebuild, "spawn-helper"), "helper", { mode: 0o644 });
    ensurePtyHelper(app, "arm64", source);
    const helper = join(release, "spawn-helper");
    expect(await readFile(helper, "utf8")).toBe("helper");
    expect(await readFile(join(packagedPrebuild, "spawn-helper"), "utf8")).toBe("helper");
    if (process.platform !== "win32") expect((await stat(helper)).mode & 0o111).not.toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
