import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverExtensions } from "./extensionManifest.js";

async function writeExtension(
  root: string,
  id: string,
  manifest: Record<string, unknown> = {
    id,
    name: "Example extension",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
  },
): Promise<void> {
  const directory = join(root, id);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "plugin.json"), JSON.stringify(manifest));
  await writeFile(join(directory, "index.ts"), "export default () => undefined;");
}

test("extension discovery reads manifests and applies root precedence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-extension-test-"));
  const workspace = join(directory, "workspace");
  const user = join(directory, "user");
  await mkdir(workspace);
  await mkdir(user);
  await writeExtension(workspace, "shared-extension");
  await writeExtension(user, "shared-extension");
  await writeExtension(user, "user-extension");

  try {
    const result = await discoverExtensions([
      { path: workspace, source: "workspace" },
      { path: user, source: "user" },
    ]);

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("duplicate extension 'shared-extension'");
    expect(result.extensions.map(({ manifest }) => manifest.id)).toEqual([
      "shared-extension",
      "user-extension",
    ]);
    expect(result.extensions[0]?.source).toBe("workspace");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("extension discovery rejects invalid manifests and paths outside the extension", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-extension-test-"));
  const root = join(directory, "extensions");
  await mkdir(root);
  await writeExtension(root, "bad-permission", {
    id: "bad-permission",
    name: "Invalid permission",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["filesystem"],
  });
  await writeExtension(root, "escaping-entry", {
    id: "escaping-entry",
    name: "Escaping entry",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
    main: "../outside.mjs",
  });

  try {
    const result = await discoverExtensions([{ path: root, source: "user" }]);

    expect(result.extensions).toHaveLength(0);
    expect(result.errors).toHaveLength(2);
    expect(result.errors.join("\n")).toContain("manifest main must name a supported file inside the extension directory");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("extension discovery reports directory symlinks instead of following them", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-extension-test-"));
  const root = join(directory, "extensions");
  const outside = join(directory, "outside-extension");
  await mkdir(root);
  await writeExtension(outside, "outside-extension");
  try {
    await symlink(outside, join(root, "linked-extension"), "junction");
  } catch {
    await rm(directory, { recursive: true, force: true });
    return;
  }

  try {
    const result = await discoverExtensions([{ path: root, source: "user" }]);
    expect(result.extensions).toHaveLength(0);
    expect(result.errors.join("\n")).toContain("extension entries must be real directories");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
