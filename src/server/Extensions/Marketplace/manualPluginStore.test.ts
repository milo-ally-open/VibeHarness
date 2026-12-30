import { expect, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  importManualPlugin,
  listManualPlugins,
  ManualPluginStoreError,
  uninstallManualPlugin,
} from "./manualPluginStore.js";

test("manual file import creates a VibeHarness manifest without executing source", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-plugin-"));
  const source = join(root, "sample plugin.mjs");
  const extensionRoot = join(root, "config", "extensions");
  const markerRoot = join(root, "config", "marketplace");
  await writeFile(source, "globalThis.__manualPluginExecuted = true; export default () => undefined;");
  const previous = Reflect.get(globalThis, "__manualPluginExecuted");

  try {
    const imported = await importManualPlugin({ sourcePath: source, extensionRoot, markerRoot });
    expect(imported).toMatchObject({ id: "sample-plugin", name: "sample plugin" });
    expect(Reflect.get(globalThis, "__manualPluginExecuted")).toBe(previous);
    const manifest = JSON.parse(await readFile(join(extensionRoot, imported.id, "plugin.json"), "utf8")) as {
      id: string;
      name: string;
      version: string;
      apiVersion: number;
      main: string;
      permissions: string[];
    };
    expect(manifest).toEqual({
      id: "sample-plugin",
      name: "sample plugin",
      version: "1.0.0",
      apiVersion: 1,
      permissions: ["tools"],
      main: "index.mjs",
    });
    expect(await listManualPlugins(markerRoot)).toHaveLength(1);

    await expect(importManualPlugin({ sourcePath: source, extensionRoot, markerRoot }))
      .rejects.toBeInstanceOf(ManualPluginStoreError);
    await uninstallManualPlugin({ id: imported.id, extensionRoot, markerRoot });
    await expect(access(join(extensionRoot, imported.id))).rejects.toThrow();
    expect(await listManualPlugins(markerRoot)).toHaveLength(0);
  } finally {
    await rm(root, { recursive: true, force: true });
    if (previous === undefined) Reflect.deleteProperty(globalThis, "__manualPluginExecuted");
    else Reflect.set(globalThis, "__manualPluginExecuted", previous);
  }
});

test("manual directory import preserves declared extension permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-plugin-hooks-"));
  const source = join(root, "hook-plugin");
  await mkdir(source);
  await writeFile(join(source, "plugin.json"), JSON.stringify({
    id: "hook-plugin",
    name: "Hook plugin",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools", "tool-hooks", "commands", "storage", "lifecycle-hooks"],
    main: "index.mjs",
  }));
  await writeFile(join(source, "index.mjs"), "export default () => undefined;");
  const extensionRoot = join(root, "config", "extensions");
  const markerRoot = join(root, "config", "marketplace");

  try {
    const imported = await importManualPlugin({ sourcePath: source, extensionRoot, markerRoot });
    const manifest = JSON.parse(await readFile(
      join(extensionRoot, imported.id, "plugin.json"),
      "utf8",
    )) as { permissions: string[] };
    expect(manifest.permissions).toEqual([
      "tools",
      "tool-hooks",
      "commands",
      "storage",
      "lifecycle-hooks",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("manual directory import accepts an MCP-only plugin without inventing an empty main entry", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-mcp-plugin-"));
  const source = join(root, "mcp-only-plugin");
  const extensionRoot = join(root, "config", "extensions");
  const markerRoot = join(root, "config", "marketplace");
  await mkdir(source);
  await writeFile(join(source, "plugin.json"), JSON.stringify({
    id: "mcp-only-plugin",
    name: "MCP-only plugin",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
  }));
  await writeFile(join(source, "mcp.json"), JSON.stringify({
    mcpServers: { example: { command: "example-mcp" } },
  }));
  await writeFile(join(source, "SKILL.md"), "---\nname: mcp-only-plugin\ndescription: MCP example\n---\nUse the example tool.");

  try {
    const imported = await importManualPlugin({ sourcePath: source, extensionRoot, markerRoot });
    expect(imported.id).toBe("mcp-only-plugin");
    const manifest = JSON.parse(await readFile(
      join(extensionRoot, imported.id, "plugin.json"),
      "utf8",
    )) as Record<string, unknown>;
    expect(manifest).not.toHaveProperty("main");
    expect(await readFile(join(extensionRoot, imported.id, "mcp.json"), "utf8"))
      .toContain("example-mcp");
    expect(await readFile(join(extensionRoot, imported.id, "SKILL.md"), "utf8"))
      .toContain("Use the example tool.");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("manual directory import derives metadata and rejects symlink content", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-plugin-"));
  const source = join(root, "directory-plugin");
  await mkdir(source);
  await writeFile(join(source, "package.json"), JSON.stringify({
    name: "Directory plugin",
    version: "2.0.0",
    main: "index.mjs",
  }));
  await writeFile(join(source, "index.mjs"), "export default () => undefined;");
  const extensionRoot = join(root, "config", "extensions");
  const markerRoot = join(root, "config", "marketplace");

  try {
    const imported = await importManualPlugin({ sourcePath: source, extensionRoot, markerRoot });
    expect(imported).toMatchObject({ id: "directory-plugin", name: "Directory plugin" });
    const manifest = JSON.parse(await readFile(join(extensionRoot, imported.id, "plugin.json"), "utf8")) as {
      version: string;
      main: string;
    };
    expect(manifest).toMatchObject({ version: "2.0.0", main: "index.mjs" });

    const linkedSource = join(root, "linked-plugin");
    const outsideFile = join(root, "outside.mjs");
    await mkdir(linkedSource);
    await writeFile(join(linkedSource, "index.mjs"), "export default () => undefined;");
    await writeFile(outsideFile, "export default () => undefined;");
    try {
      await symlink(outsideFile, join(linkedSource, "outside.mjs"), "file");
    } catch {
      return;
    }
    await expect(importManualPlugin({
      sourcePath: linkedSource,
      extensionRoot: join(root, "linked-extensions"),
      markerRoot: join(root, "linked-marketplace"),
    })).rejects.toThrow("symbolic link");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
