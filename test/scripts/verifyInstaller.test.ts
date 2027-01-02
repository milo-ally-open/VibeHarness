import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { verifyInstallerOutput } from "../../scripts/package/verifyInstaller.js";

const platformInstallers = {
  win: ["VibeHarness-Setup-r8-0.1.0-x64.exe"],
  mac: ["VibeHarness-0.1.0-arm64.dmg", "VibeHarness-0.1.0-arm64.zip"],
  linux: ["VibeHarness-0.1.0-x86_64.AppImage", "vibeharness_0.1.0_amd64.deb"],
} as const;

const metadataNames = {
  win: "latest.yml",
  mac: "latest-mac.yml",
  linux: "latest-linux.yml",
} as const;

test("installer verification rejects incorrect per-file SHA-512 and size metadata on every platform", async () => {
  const scratchParent = resolve("build", "test-temp");
  await mkdir(scratchParent, { recursive: true });
  const root = await mkdtemp(join(scratchParent, "installer-verifier-"));
  try {
    for (const platform of ["win", "mac", "linux"] as const) {
      const output = join(root, platform);
      await mkdir(output);
      const metadataName = metadataNames[platform];
      const actualEntries: Array<{ file: string; sha512: string; size: number }> = [];

      for (const [index, file] of platformInstallers[platform].entries()) {
        // Keep fixture bytes and all temporary files on the workspace volume.
        const bytes = Buffer.alloc(1024 * 1024, index + 17);
        await writeFile(join(output, file), bytes);
        actualEntries.push({
          file,
          sha512: createHash("sha512").update(bytes).digest("base64"),
          size: bytes.byteLength,
        });
      }

      const writeMetadata = async (entries: typeof actualEntries) => {
        const body = ["version: 0.1.0", "files:", ...entries.flatMap(entry => [
          `  - url: ${entry.file}`,
          `    sha512: ${entry.sha512}`,
          `    size: ${entry.size}`,
        ]), ""].join("\n");
        await writeFile(join(output, metadataName), body);
      };

      const incorrectDigest = actualEntries.map(entry => ({ ...entry }));
      incorrectDigest[incorrectDigest.length - 1]!.sha512 = "DEFINITELY_WRONG";
      await writeMetadata(incorrectDigest);
      await expect(verifyInstallerOutput(output, platform)).rejects.toThrow("checksum or size differs");

      const incorrectSize = actualEntries.map(entry => ({ ...entry }));
      incorrectSize[incorrectSize.length - 1]!.size++;
      await writeMetadata(incorrectSize);
      await expect(verifyInstallerOutput(output, platform)).rejects.toThrow("checksum or size differs");

      await writeMetadata(actualEntries);
      await expect(verifyInstallerOutput(output, platform)).resolves.toBeUndefined();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("Windows custom installers remain verifiable when electron-builder metadata is absent", async () => {
  const scratchParent = resolve("build", "test-temp");
  await mkdir(scratchParent, { recursive: true });
  const output = await mkdtemp(join(scratchParent, "installer-verifier-win-"));
  try {
    await writeFile(join(output, platformInstallers.win[0]), Buffer.alloc(1024 * 1024, 31));
    await expect(verifyInstallerOutput(output, "win")).resolves.toBeUndefined();
  } finally {
    await rm(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
