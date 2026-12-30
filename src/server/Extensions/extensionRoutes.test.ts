import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "../server.js";

const roots: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "VIBEHARNESS_BUN_EXECUTABLE",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("extension API discovers local packages and controls their runtime lifecycle", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-extension-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const extensionDirectory = join(workspace, ".vibeharness", "extensions", "api-example");
  await mkdir(extensionDirectory, { recursive: true });
  const commandDirectory = join(workspace, ".vibeharness", "commands");
  await mkdir(commandDirectory, { recursive: true });
  await writeFile(join(commandDirectory, "workspace-check.md"), [
    "---",
    "description: Check this workspace",
    "---",
    "Review the workspace: $ARGUMENTS",
  ].join("\n"));
  await writeFile(join(extensionDirectory, "plugin.json"), JSON.stringify({
    id: "api-example",
    name: "API example",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools", "commands"],
    main: "index.mjs",
  }));
  await writeFile(join(extensionDirectory, "index.mjs"), `
    export default (api) => {
      api.registerCommand({
        name: "api-greet",
        description: "Create a greeting request.",
        run: (args) => "Say hello to " + args,
      });
      api.registerTool({
        id: "api-example.tool",
        definition: {
          name: "api_example_tool",
          description: "Example tool",
          inputSchema: { safeParse: (value) => ({ success: true, data: value }) },
        },
        program: {
          describe: () => ({ toolId: "api-example.tool", version: "1", capabilities: [], constraints: [] }),
          inspect: () => ({}),
          propose: () => ({}),
          validate: () => ({ valid: true, issues: [] }),
        },
        execute: async () => ({ content: "ok" }),
      });
    };
  `);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const listedResponse = await fetch(`${baseUrl}/api/extensions/refresh`, { method: "POST" });
    expect(listedResponse.status).toBe(200);
    const listed = await listedResponse.json() as {
      extensions: Array<{ id: string; enabled: boolean; state: string; path?: string; managed?: boolean }>;
    };
    expect(listed.extensions).toContainEqual(expect.objectContaining({
      id: "api-example",
      enabled: false,
      state: "disabled",
    }));
    expect(listed.extensions[0]).not.toHaveProperty("path");

    const unmanagedDelete = await fetch(`${baseUrl}/api/extensions/api-example`, {
      method: "DELETE",
    });
    expect(unmanagedDelete.status).toBe(404);
    expect((await fetch(`${baseUrl}/api/extensions`).then((response) => response.json()) as {
      extensions: Array<{ id: string }>;
    }).extensions.some((extension) => extension.id === "api-example")).toBe(true);

    const enabledResponse = await fetch(`${baseUrl}/api/extensions/api-example/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(enabledResponse.status).toBe(200);
    expect((await enabledResponse.json() as { extension: { enabled: boolean; state: string } })
      .extension).toMatchObject({ enabled: true, state: "active" });
    const commandList = await fetch(`${baseUrl}/api/commands`)
      .then((response) => response.json()) as {
        commands: Array<{ name: string; description?: string; source: string }>;
      };
    expect(commandList.commands).toContainEqual({
      name: "api-greet",
      description: "Create a greeting request.",
      source: "plugin:api-example",
    });
    expect(commandList.commands).toContainEqual({
      name: "workspace-check",
      description: "Check this workspace",
      source: "workspace",
    });

    const disabledResponse = await fetch(`${baseUrl}/api/extensions/api-example/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(disabledResponse.status).toBe(200);
    expect((await disabledResponse.json() as { extension: { enabled: boolean; state: string } })
      .extension).toMatchObject({ enabled: false, state: "disabled" });
    expect((await fetch(`${baseUrl}/api/commands`).then((response) => response.json()) as {
      commands: unknown[];
    }).commands).toEqual([{
      name: "workspace-check",
      description: "Check this workspace",
      source: "workspace",
    }]);

    const importDirectory = join(root, "import-source");
    await mkdir(importDirectory);
    const importFile = join(importDirectory, "imported extension.mjs");
    await writeFile(importFile, "export default () => undefined;");
    const importedResponse = await fetch(`${baseUrl}/api/extensions/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourcePath: importFile }),
    });
    expect(importedResponse.status).toBe(201);
    const installedList = await fetch(`${baseUrl}/api/extensions`)
      .then((response) => response.json()) as {
        extensions: Array<{ id: string; managed: boolean }>;
      };
    expect(installedList.extensions).toContainEqual(expect.objectContaining({
      id: "imported-extension",
      managed: true,
    }));

    const removedResponse = await fetch(`${baseUrl}/api/extensions/imported-extension`, {
      method: "DELETE",
    });
    expect(removedResponse.status).toBe(200);
    const finalList = await fetch(`${baseUrl}/api/extensions`)
      .then((response) => response.json()) as { extensions: Array<{ id: string }> };
    expect(finalList.extensions.some((extension) => extension.id === "imported-extension")).toBe(false);
  } finally {
    await server.close();
  }
}, 20_000);

test("extension API imports and toggles an MCP + Skill plugin through its full lifecycle", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-skill-extension-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(home, { recursive: true }),
  ]);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_BUN_EXECUTABLE = process.execPath;
  process.env.XDG_DATA_HOME = join(root, "data");

  const sourcePath = resolve(import.meta.dir, "../../../examples/plugins/mcp-skill-starter");
  const server = await startServer({ port: 0, mcpHomeDirectory: home });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const listSkills = async (): Promise<string[]> => {
      const result = await fetch(`${baseUrl}/api/skills`).then((response) => response.json()) as {
        skills: Array<{ name: string }>;
      };
      return result.skills.map((skill) => skill.name);
    };
    const listTools = async (): Promise<string[]> => {
      const result = await fetch(`${baseUrl}/api/tools/catalog`).then((response) => response.json()) as {
        tools: Array<{ name: string }>;
      };
      return result.tools.map((tool) => tool.name);
    };
    const listMcpServers = async (): Promise<Record<string, { status: string; toolCount: number }>> => {
      const result = await fetch(`${baseUrl}/api/mcp`).then((response) => response.json()) as {
        servers: Record<string, { status: string; toolCount: number }>;
      };
      return result.servers;
    };
    const toolName = "mcp__hello_world__greet_4855372ab9";

    const importedResponse = await fetch(`${baseUrl}/api/extensions/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourcePath }),
    });
    expect(importedResponse.status).toBe(201);
    expect((await importedResponse.json() as {
      extension: { id: string; enabled: boolean; state: string };
    }).extension).toMatchObject({ id: "mcp-skill-starter", enabled: true, state: "active" });
    expect(await listSkills()).toContain("mcp-skill-starter");
    expect(await listTools()).toContain(toolName);
    expect((await listMcpServers()).hello_world).toMatchObject({ status: "ready", toolCount: 1 });

    const disabledResponse = await fetch(`${baseUrl}/api/extensions/mcp-skill-starter/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect((await disabledResponse.json() as {
      extension: { enabled: boolean; state: string };
    }).extension).toMatchObject({ enabled: false, state: "disabled" });
    expect(await listSkills()).not.toContain("mcp-skill-starter");
    expect(await listTools()).not.toContain(toolName);
    expect(await listMcpServers()).not.toHaveProperty("hello_world");

    await fetch(`${baseUrl}/api/extensions/refresh`, { method: "POST" });
    const refreshed = await fetch(`${baseUrl}/api/extensions`).then((response) => response.json()) as {
      extensions: Array<{ id: string; enabled: boolean; state: string }>;
    };
    expect(refreshed.extensions.find((extension) => extension.id === "mcp-skill-starter"))
      .toMatchObject({ enabled: false, state: "disabled" });
    expect(await listSkills()).not.toContain("mcp-skill-starter");
    expect(await listTools()).not.toContain(toolName);
    expect(await listMcpServers()).not.toHaveProperty("hello_world");

    const enabledResponse = await fetch(`${baseUrl}/api/extensions/mcp-skill-starter/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect((await enabledResponse.json() as {
      extension: { enabled: boolean; state: string };
    }).extension).toMatchObject({ enabled: true, state: "active" });
    expect(await listSkills()).toContain("mcp-skill-starter");
    expect(await listTools()).toContain(toolName);
    expect((await listMcpServers()).hello_world).toMatchObject({ status: "ready", toolCount: 1 });

    const removedResponse = await fetch(`${baseUrl}/api/extensions/mcp-skill-starter`, {
      method: "DELETE",
    });
    expect(removedResponse.status).toBe(200);
    const finalState = await fetch(`${baseUrl}/api/extensions`).then((response) => response.json()) as {
      extensions: Array<{ id: string }>;
    };
    expect(finalState.extensions.some((extension) => extension.id === "mcp-skill-starter")).toBe(false);
    expect(await listSkills()).not.toContain("mcp-skill-starter");
    expect(await listTools()).not.toContain(toolName);
    expect(await listMcpServers()).not.toHaveProperty("hello_world");
  } finally {
    await server.close();
  }
}, 30_000);
