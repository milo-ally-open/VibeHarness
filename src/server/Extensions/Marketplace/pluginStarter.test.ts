import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createRuntime,
  createToolCatalog,
  ToolCatalogToken,
  type ToolExecutionContext,
} from "@vibeharness/sdk";
import { listSkills } from "../../../kernel/context/Skills/skills.js";
import { discoverExtensions } from "../../../kernel/extensions/Manifest/extensionManifest.js";
import { McpManager, readMcpConfig } from "../../../kernel/mcp/module.js";
import { mcpToolName } from "../../../kernel/tools/MCPTool/mcpTool.js";
import {
  importManualPlugin,
  uninstallManualPlugin,
} from "./manualPluginStore.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { recursive: true, force: true })));
});

test("MCP + Skill starter imports, runs, indexes its Skill, and unloads its tool", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-plugin-starter-"));
  temporaryRoots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  const extensionRoot = join(root, "config", "extensions");
  const markerRoot = join(root, "config", "marketplace");
  const sourcePath = resolve(import.meta.dir, "../../../../examples/plugins/mcp-skill-starter");
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(home, { recursive: true }),
  ]);

  const imported = await importManualPlugin({ sourcePath, extensionRoot, markerRoot });
  const installedPath = join(extensionRoot, imported.id);
  const discovered = await discoverExtensions([{ path: extensionRoot, source: "user" }]);
  expect(discovered.errors).toEqual([]);
  expect(discovered.extensions.map((extension) => extension.manifest.id))
    .toContain("mcp-skill-starter");

  const skills = await listSkills(workspace, home, undefined, [installedPath]);
  expect(skills).toContainEqual(expect.objectContaining({
    name: "mcp-skill-starter",
    description: "Use the greeting tool when the user asks for a short personalized greeting.",
  }));

  const config = await readMcpConfig({ homeDirectory: home, workspaceRoot: workspace, pluginRoots: [installedPath] });
  expect(config.errors).toEqual([]);
  expect(resolve(config.servers.hello_world?.args?.[0] ?? ""))
    .toBe(resolve(installedPath, "server.ts"));

  const runtime = await createRuntime({
    plugins: [{ plugin: createToolCatalog({ name: "plugin-starter-test.catalog", version: "1.0.0" }) }],
  });
  const catalog = runtime.get(ToolCatalogToken);
  const manager = new McpManager(catalog, undefined, home, {
    VIBEHARNESS_BUN_EXECUTABLE: process.execPath,
  });
  const context: ToolExecutionContext = { runId: "plugin-starter-test", sessionId: "plugin-starter-test" };

  try {
    await manager.start(config.servers);
    expect(manager.statuses().hello_world).toEqual({ status: "ready", toolCount: 1 });
    const toolName = mcpToolName("hello_world", "greet");
    expect(toolName).toBe("mcp__hello_world__greet_4855372ab9");
    expect(catalog.list("task").map((tool) => tool.definition.name)).toContain(toolName);
    const result = await catalog.execute(toolName, { name: "Ada" }, context);
    expect(result.content).toContain("Hello, Ada!");

    await manager.dispose();
    expect(catalog.list("task").map((tool) => tool.definition.name)).not.toContain(toolName);
  } finally {
    await manager.dispose();
    await runtime.dispose();
    await uninstallManualPlugin({ id: imported.id, extensionRoot, markerRoot });
  }
});
