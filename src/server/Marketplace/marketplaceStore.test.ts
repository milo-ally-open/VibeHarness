import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readMcpConfigFile } from "@vibeharness/agent";
import {
  createMarketplaceStore,
  MarketplaceStoreError,
  type MarketItem,
} from "./marketplaceStore.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setupStore() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-marketplace-"));
  roots.push(root);
  const bundlesDirectory = join(root, "bundles");
  const skillsDirectory = join(root, "home", ".vibeharness", "skills");
  const homeDirectory = join(root, "home");
  const markerDirectory = join(root, "config", "marketplace");
  const skillDirectory = join(bundlesDirectory, "skills", "demo-skill");
  const mcpDirectory = join(bundlesDirectory, "mcp");
  const pluginDirectory = join(bundlesDirectory, "plugins");
  await Promise.all([
    mkdir(skillDirectory, { recursive: true }),
    mkdir(mcpDirectory, { recursive: true }),
    mkdir(pluginDirectory, { recursive: true }),
  ]);
  await writeFile(join(skillDirectory, "SKILL.md"), "---\nname: Demo\n---\nUse this skill.");
  await writeFile(join(mcpDirectory, "demo-mcp.json"), JSON.stringify({
    server: { url: "https://example.test/mcp" },
  }));
  await writeFile(join(pluginDirectory, "demo-plugin.ts"), "export default () => undefined;");
  const items: MarketItem[] = [
    {
      id: "demo-skill", type: "skill", name: "Demo Skill", description: "A test skill.",
      category: "Testing", source: "builtin", tags: [], version: "1.0.0",
      entry: "skills/demo-skill", entryKind: "dir",
    },
    {
      id: "demo-mcp", type: "mcp", name: "Demo MCP", description: "A test MCP.",
      category: "Development", source: "builtin", tags: [], version: "1.0.0",
      entry: "mcp/demo-mcp.json", entryKind: "file", requiresEnv: ["DEMO_TOKEN"],
    },
    {
      id: "demo-plugin", type: "plugin", name: "Demo plugin", description: "API mismatch.",
      category: "Development", source: "builtin", tags: [], version: "1.0.0",
      entry: "plugins/demo-plugin.ts", entryKind: "file",
    },
  ];
  await writeFile(join(bundlesDirectory, "index.json"), JSON.stringify({ items }));
  return {
    root,
    homeDirectory,
    skillsDirectory,
    markerDirectory,
    bundlesDirectory,
    store: createMarketplaceStore({ bundlesDirectory, skillsDirectory, homeDirectory, markerDirectory }),
  };
}

test("bundled sources can be read through a directory alias", async () => {
  const { root, bundlesDirectory, skillsDirectory, homeDirectory, markerDirectory } = await setupStore();
  const alias = join(root, "bundles-alias");
  await symlink(bundlesDirectory, alias, "junction");
  const store = createMarketplaceStore({ bundlesDirectory: alias, skillsDirectory, homeDirectory, markerDirectory });
  expect((await store.detail("skill", "demo-skill")).detail).toBe("Use this skill.");
  expect(await store.install("skill", "demo-skill")).toMatchObject({ overwritten: false });
});

test("official skill detail, install, overwrite, and managed uninstall follow the catalog entry", async () => {
  const { store, skillsDirectory, markerDirectory } = await setupStore();
  const detail = await store.detail("skill", "demo-skill");
  expect(detail.detail).toBe("Use this skill.");

  expect(await store.install("skill", "demo-skill")).toEqual({
    id: "demo-skill", type: "skill", overwritten: false,
  });
  expect(await readFile(join(skillsDirectory, "demo-skill", "SKILL.md"), "utf8"))
    .toContain("Use this skill.");
  expect(await store.install("skill", "demo-skill")).toMatchObject({ overwritten: true });
  expect(await store.list().then(({ entries }) => entries.find((item) => item.id === "demo-skill")))
    .toMatchObject({ installed: true, installable: true });

  await store.uninstall("skill", "demo-skill");
  await expect(readFile(join(skillsDirectory, "demo-skill", "SKILL.md"), "utf8")).rejects.toThrow();
  await expect(readFile(join(markerDirectory, "skill-demo-skill.json"), "utf8")).rejects.toThrow();
});

test("marketplace install preserves unmanaged skill data and plugin API incompatibility", async () => {
  const { store, skillsDirectory } = await setupStore();
  await mkdir(join(skillsDirectory, "demo-skill"), { recursive: true });
  await writeFile(join(skillsDirectory, "demo-skill", "SKILL.md"), "authored locally");
  await expect(store.install("skill", "demo-skill"))
    .rejects.toMatchObject({ statusCode: 409 });
  expect(await readFile(join(skillsDirectory, "demo-skill", "SKILL.md"), "utf8"))
    .toBe("authored locally");

  const plugin = (await store.list()).entries.find((item) => item.type === "plugin");
  expect(plugin).toMatchObject({ installable: false });
  await expect(store.install("plugin", "demo-plugin"))
    .rejects.toBeInstanceOf(MarketplaceStoreError);
});

test("official MCP install preserves unrelated config and only removes marketplace-managed entry", async () => {
  const { store, homeDirectory, markerDirectory } = await setupStore();
  await mkdir(join(homeDirectory, ".vibeharness"), { recursive: true });
  await writeFile(join(homeDirectory, ".vibeharness", "mcp.json"), JSON.stringify({
    mcpServers: { local: { command: "local-mcp" } },
  }));

  expect(await store.install("mcp", "demo-mcp")).toMatchObject({
    id: "demo-mcp", type: "mcp", overwritten: false,
  });
  expect(await store.list().then(({ entries }) => entries.find((item) => item.id === "demo-mcp")))
    .toMatchObject({ installed: true, installable: true, envReady: false });
  expect(await readMcpConfigFile(homeDirectory)).toMatchObject({
    local: { command: "local-mcp" },
    "demo-mcp": { url: "https://example.test/mcp" },
  });

  await store.uninstall("mcp", "demo-mcp");
  expect(await readMcpConfigFile(homeDirectory)).toEqual({ local: { command: "local-mcp" } });
  await expect(readFile(join(markerDirectory, "mcp-demo-mcp.json"), "utf8")).rejects.toThrow();
});

test("marketplace install rejects unowned MCP entries and invalid catalog paths", async () => {
  const setup = await setupStore();
  await mkdir(join(setup.homeDirectory, ".vibeharness"), { recursive: true });
  await writeFile(join(setup.homeDirectory, ".vibeharness", "mcp.json"), JSON.stringify({
    mcpServers: { "demo-mcp": { url: "https://local.test/mcp" } },
  }));
  await expect(setup.store.install("mcp", "demo-mcp")).rejects.toMatchObject({ statusCode: 409 });
  await expect(setup.store.uninstall("mcp", "demo-mcp")).rejects.toMatchObject({ statusCode: 404 });

  const brokenRoot = join(setup.root, "broken");
  await mkdir(brokenRoot);
  await writeFile(join(brokenRoot, "index.json"), JSON.stringify({ items: [{
    id: "escape", type: "skill", name: "Escape", description: "", category: "", source: "x",
    tags: [], version: "1", entry: "../../outside", entryKind: "dir",
  }] }));
  const broken = createMarketplaceStore({
    bundlesDirectory: brokenRoot,
    skillsDirectory: setup.skillsDirectory,
    homeDirectory: setup.homeDirectory,
    markerDirectory: setup.markerDirectory,
  });
  await expect(broken.detail("skill", "escape")).rejects.toMatchObject({ statusCode: 500 });
});

test("bundled catalog plugins are installable and load cleanly in VibeHarness ExtensionHost", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-marketplace-bundle-"));
  roots.push(root);
  const bundlesDirectory = resolve("resources", "marketplace");
  const homeDirectory = join(root, "home");
  const store = createMarketplaceStore({
    bundlesDirectory,
    skillsDirectory: join(root, "skills"),
    homeDirectory,
    markerDirectory: join(root, "markers"),
  });
  const { entries } = await store.list();
  expect(entries.length).toBe(189);
  expect(entries.filter((entry) => entry.type === "skill")).toHaveLength(169);
  expect(entries.filter((entry) => entry.type === "mcp")).toHaveLength(10);
  const plugins = entries.filter((entry) => entry.type === "plugin");
  expect(plugins).toHaveLength(10);
  expect(plugins.every((entry) => entry.installable && entry.entryKind === "dir")).toBe(true);

  for (const plugin of plugins) {
    const installed = await store.install("plugin", plugin.id);
    expect(installed).toEqual({ id: plugin.id, type: "plugin", overwritten: false });
  }

  const { createAgentHarness } = await import("../../kernel/harness.js");
  const harness = await createAgentHarness({
    watch: false,
    extensionStorageRoot: join(root, "extension-data"),
    extensionRoots: [{ path: join(homeDirectory, ".vibeharness", "extensions"), source: "user" }],
  });
  try {
    await harness.extensions.discover();
    const discovered = harness.extensions.list();
    expect(discovered.errors).toEqual([]);
    expect(discovered.extensions).toHaveLength(10);
    for (const plugin of plugins) {
      const activated = await harness.extensions.setEnabled(plugin.id, true);
      expect(activated.state).toBe("active");
    }
  } finally {
    await harness.dispose();
  }

  for (const plugin of plugins) {
    await store.uninstall("plugin", plugin.id);
  }
});

test("syncManagedPlugins upgrades stale installed official plugins and removes obsolete files", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-sync-"));
  roots.push(root);
  const homeDirectory = join(root, "home");
  const extensionsDirectory = join(homeDirectory, ".vibeharness", "extensions");
  const store = createMarketplaceStore({
    bundlesDirectory: join(process.cwd(), "resources", "marketplace"),
    skillsDirectory: join(homeDirectory, ".vibeharness", "skills"),
    extensionsDirectory,
    homeDirectory,
    markerDirectory: join(root, "markers"),
  });

  await store.install("plugin", "computer-use");
  const installedRoot = join(extensionsDirectory, "computer-use");
  await writeFile(join(installedRoot, "index.ts"), "// stale legacy entrypoint", "utf8");
  await rm(join(installedRoot, "mcp.json"));

  const synced = await store.syncManagedPlugins();
  expect(synced).toEqual(["computer-use"]);
  expect(await readFile(join(installedRoot, "mcp.json"), "utf8")).toContain("computer_use");
  await expect(readFile(join(installedRoot, "index.ts"), "utf8")).rejects.toThrow();
});
