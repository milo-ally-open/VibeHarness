import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";
import { createCommunityCatalog } from "./Community/Catalog/communityCatalog.js";
import { createThirdPartyCatalog } from "./ThirdParty/Catalog/thirdPartyCatalog.js";

const roots: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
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

test("marketplace BFF lists bundled entries and completes an official skill lifecycle", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-marketplace-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const bundles = join(root, "resources", "marketplace");
  const skill = join(bundles, "skills", "route-skill");
  const home = join(root, "home");
  await mkdir(workspace, { recursive: true });
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, "SKILL.md"), "---\nname: Route skill\n---\nInstalled through the marketplace.");
  await writeFile(join(bundles, "index.json"), JSON.stringify({ items: [{
    id: "route-skill",
    type: "skill",
    name: "Route skill",
    description: "Marketplace route test.",
    category: "Testing",
    source: "builtin",
    tags: [],
    version: "1.0.0",
    entry: "skills/route-skill",
    entryKind: "dir",
  }] }));
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({
    port: 0,
    marketplaceDirectory: bundles,
    mcpHomeDirectory: home,
    builtinSkillsDirectory: join(root, "empty-builtin-skills"),
  });
  try {
    const baseUrl = "http://127.0.0.1:" + server.port;
    const listed = await fetch(baseUrl + "/api/marketplace").then((response) => response.json()) as {
      entries: Array<{ id: string; installed: boolean; installable: boolean }>;
    };
    expect(listed.entries).toContainEqual(expect.objectContaining({
      id: "route-skill",
      installed: false,
      installable: true,
    }));

    const detail = await fetch(baseUrl + "/api/marketplace/detail?type=skill&id=route-skill")
      .then((response) => response.json()) as { detail?: string };
    expect(detail.detail).toBe("Installed through the marketplace.");

    const installed = await fetch(baseUrl + "/api/marketplace/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "skill", id: "route-skill" }),
    });
    expect(installed.status).toBe(200);
    expect(await installed.json()).toMatchObject({ id: "route-skill", type: "skill" });

    const removed = await fetch(baseUrl + "/api/marketplace/uninstall", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "skill", id: "route-skill" }),
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ removed: true });
  } finally {
    await server.close();
  }
}, 20_000);

test("marketplace BFF imports, lists, and uninstalls a manually owned Skill", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-skill-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const bundles = join(root, "resources", "marketplace");
  const home = join(root, "home");
  const sourceSkill = join(root, "imports", "local-review");
  await mkdir(workspace, { recursive: true });
  await mkdir(bundles, { recursive: true });
  await mkdir(sourceSkill, { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(bundles, "index.json"), JSON.stringify({ items: [] }));
  await writeFile(join(sourceSkill, "SKILL.md"), "---\nname: Local Review\n---\nImported by the user.");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({
    port: 0,
    marketplaceDirectory: bundles,
    mcpHomeDirectory: home,
    builtinSkillsDirectory: join(root, "empty-builtin-skills"),
  });
  try {
    const baseUrl = "http://127.0.0.1:" + server.port;
    const imported = await fetch(baseUrl + "/api/marketplace/skills/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourcePath: sourceSkill }),
    });
    expect(imported.status).toBe(201);
    expect(await imported.json()).toEqual({ skill: { id: "local-review", name: "Local Review" } });

    const mine = await fetch(baseUrl + "/api/marketplace?channel=mine")
      .then((response) => response.json()) as {
        entries: Array<{ id: string; source: string; installed: boolean }>;
      };
    expect(mine.entries).toContainEqual(expect.objectContaining({
      id: "local-review",
      source: "manual",
      installed: true,
    }));

    const removed = await fetch(baseUrl + "/api/marketplace/uninstall", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "skill", id: "local-review" }),
    });
    expect(removed.status).toBe(200);
    expect(await readFile(join(home, ".vibeharness", "skills", "local-review", "SKILL.md"))
      .then(() => true, () => false)).toBe(false);
  } finally {
    await server.close();
  }
}, 20_000);

test("marketplace BFF serves the community channel and channel-specific details", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-community-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const bundles = join(root, "resources", "marketplace");
  const home = join(root, "home");
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(bundles, { recursive: true });
  await writeFile(join(bundles, "index.json"), JSON.stringify({ items: [] }));
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const communityCatalog = createCommunityCatalog({
    repository: { owner: "test", name: "api" },
    wait: async () => undefined,
    fetch: async (url) => url.includes("git/trees")
      ? Response.json({
        tree: [
          { type: "blob", path: "skills/community-skill/item.json", sha: "b000001" },
          { type: "blob", path: "skills/community-skill/SKILL.md", sha: "b000002" },
        ],
      })
      : new Response(url.includes("/blobs/b000001/")
        ? JSON.stringify({ type: "skill", name: "Community Skill" })
        : "---\nname: Community Skill\n---\nFrom the community source."),
  });
  const server = await startServer({
    port: 0,
    marketplaceDirectory: bundles,
    communityCatalog,
    builtinSkillsDirectory: join(root, "empty-builtin-skills"),
    mcpHomeDirectory: home,
  });
  try {
    const baseUrl = "http://127.0.0.1:" + server.port;
    const listed = await fetch(baseUrl + "/api/marketplace?channel=community")
      .then((response) => response.json()) as { entries: Array<Record<string, unknown>> };
    expect(listed.entries).toEqual([{
      id: "community-skill",
      type: "skill",
      name: "Community Skill",
      description: "community-skill (community)",
      category: "Productivity",
      source: "community",
      tags: [],
      version: "0.0.0",
      entry: "skills/community-skill",
      entryKind: "dir",
      installed: false,
      managed: false,
      installable: true,
    }]);

    const detail = await fetch(baseUrl + "/api/marketplace/detail?channel=community&type=skill&id=community-skill")
      .then((response) => response.json()) as { detail?: string };
    expect(detail.detail).toBe("From the community source.");

    const installed = await fetch(baseUrl + "/api/marketplace/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "skill", id: "community-skill", channel: "community" }),
    });
    expect(installed.status).toBe(200);
    expect(await readFile(join(home, ".vibeharness", "skills", "community-skill", "SKILL.md"), "utf8"))
      .toContain("From the community source.");

    const removed = await fetch(baseUrl + "/api/marketplace/uninstall", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "skill", id: "community-skill", channel: "community" }),
    });
    expect(removed.status).toBe(200);
  } finally {
    await server.close();
  }
}, 20_000);

test("marketplace BFF serves, installs, and removes a third-party Skill", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-thirdparty-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const bundles = join(root, "resources", "marketplace");
  const home = join(root, "home");
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(bundles, { recursive: true });
  await writeFile(join(bundles, "index.json"), JSON.stringify({ items: [] }));
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const skillBody = "---\nname: Remote Route Skill\n---\nServed by the third-party route.";
  const thirdPartyCatalog = createThirdPartyCatalog({
    retries: 0,
    wait: async () => undefined,
    clawHubBaseUrl: "https://claw.test",
    skillHubBaseUrl: "https://skill.test",
    fetch: async (url) => {
      if (url.startsWith("https://claw.test/api/v1/skills?")) return Response.json({ items: [] });
      if (url === "https://skill.test/api/skills?page=1&pageSize=50") {
        return Response.json({ code: 0, data: {
          total: 1,
          skills: [{ slug: "remote-route", name: "Remote Route Skill", version: "1.0.0" }],
        } });
      }
      if (url === "https://skill.test/api/v1/skills/remote-route") {
        return Response.json({ skill: { slug: "remote-route", name: "Remote Route Skill", version: "1.0.0" } });
      }
      if (url === "https://skill.test/api/v1/skills/remote-route/files") {
        return Response.json({ files: [{ path: "SKILL.md", size: new TextEncoder().encode(skillBody).byteLength }] });
      }
      if (url === "https://skill.test/api/v1/skills/remote-route/file?path=SKILL.md") {
        return new Response(skillBody);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const server = await startServer({
    port: 0,
    marketplaceDirectory: bundles,
    thirdPartyCatalog,
    builtinSkillsDirectory: join(root, "empty-builtin-skills"),
    mcpHomeDirectory: home,
  });
  try {
    const baseUrl = "http://127.0.0.1:" + server.port;
    const listed = await fetch(baseUrl + "/api/marketplace/thirdparty?source=skillhub")
      .then((response) => response.json()) as {
        items: Array<{ id: string; name: string; installable: boolean }>;
        sources: Record<string, string>;
      };
    expect(listed.items).toEqual([expect.objectContaining({
      id: "skillhub-remote-route",
      name: "Remote Route Skill",
      installable: true,
    })]);
    expect(listed.sources.skillhub).toBe("ok");

    const detail = await fetch(baseUrl + "/api/marketplace/thirdparty/detail?id=skillhub-remote-route")
      .then((response) => response.json()) as { detail?: string };
    expect(detail.detail).toBe("Served by the third-party route.");

    const installed = await fetch(baseUrl + "/api/marketplace/thirdparty/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "skillhub-remote-route" }),
    });
    expect(installed.status).toBe(200);
    expect(await readFile(join(home, ".vibeharness", "skills", "skillhub-remote-route", "SKILL.md"), "utf8"))
      .toBe(skillBody);

    const mine = await fetch(baseUrl + "/api/marketplace?channel=mine")
      .then((response) => response.json()) as {
        entries: Array<{ id: string; type: string; managed: boolean; installed: boolean }>;
      };
    expect(mine.entries).toContainEqual(expect.objectContaining({
      id: "skillhub-remote-route",
      type: "skill",
      managed: true,
      installed: true,
    }));
    const mineDetail = await fetch(
      baseUrl + "/api/marketplace/detail?channel=mine&type=skill&id=skillhub-remote-route",
    ).then((response) => response.json()) as { detail?: string };
    expect(mineDetail.detail).toBe("Served by the third-party route.");

    const removed = await fetch(baseUrl + "/api/marketplace/uninstall", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "skill", id: "skillhub-remote-route" }),
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ removed: true });
  } finally {
    await server.close();
  }
}, 20_000);

test("marketplace BFF auto-enables installed plugins with tools and bundled skills, and unloads on uninstall", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-marketplace-plugin-e2e-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const bundles = join(root, "resources", "marketplace");
  const pluginBundle = join(bundles, "plugins", "demo-plugin");
  await mkdir(workspace, { recursive: true });
  await mkdir(pluginBundle, { recursive: true });
  await writeFile(join(pluginBundle, "plugin.json"), JSON.stringify({
    id: "demo-plugin",
    name: "Demo Plugin",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
    main: "index.mjs",
  }));
  await writeFile(join(pluginBundle, "index.mjs"), `
    export default (api) => {
      api.registerTool({
        id: "demo.tool",
        definition: {
          name: "demo_plugin_tool",
          description: "Demo tool",
          inputSchema: { safeParse: (v) => ({ success: true, data: v }) },
        },
        program: {
          describe: () => ({ toolId: "demo.tool", version: "1", capabilities: [], constraints: [] }),
          inspect: () => ({}),
          propose: async () => ({ toolId: "demo.tool", baseVersion: "1", candidateVersion: "1", state: {} }),
          validate: async () => ({ valid: true, issues: [] }),
        },
        execute: async () => ({ content: "ok" }),
      });
    };
  `);
  await writeFile(join(pluginBundle, "SKILL.md"), [
    "---",
    "name: demo-plugin",
    "description: Skill bundled inside demo-plugin.",
    "---",
    "# Demo Plugin Skill",
  ].join("\n"));
  await writeFile(join(bundles, "index.json"), JSON.stringify({
    version: 1,
    items: [{
      id: "demo-plugin",
      type: "plugin",
      name: "Demo Plugin",
      description: "Demo plugin",
      category: "开发工具",
      source: "builtin",
      tags: [],
      version: "1.0.0",
      entry: "plugins/demo-plugin",
      entryKind: "dir",
    }],
  }));

  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  const server = await startServer({
    port: 0,
    mcpHomeDirectory: join(root, "home"),
    marketplaceDirectory: bundles,
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const installed = await fetch(baseUrl + "/api/marketplace/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "plugin", id: "demo-plugin" }),
    });
    expect(installed.status).toBe(200);
    const installedBody = await installed.json() as { extension?: { id: string; state: string; tools: string[] } };
    expect(installedBody.extension).toMatchObject({
      id: "demo-plugin",
      state: "active",
      tools: ["demo_plugin_tool"],
    });

    const skillsRes = await fetch(baseUrl + "/api/skills")
      .then((res) => res.json()) as { skills: Array<{ name: string }> };
    expect(skillsRes.skills.some((skill) => skill.name === "demo-plugin")).toBe(true);

    const uninstalled = await fetch(baseUrl + "/api/marketplace/uninstall", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "plugin", id: "demo-plugin" }),
    });
    expect(uninstalled.status).toBe(200);

    const skillsAfter = await fetch(baseUrl + "/api/skills")
      .then((res) => res.json()) as { skills: Array<{ name: string }> };
    expect(skillsAfter.skills.some((skill) => skill.name === "demo-plugin")).toBe(false);
  } finally {
    await server.close();
  }
}, 20_000);

test("installing a marketplace MCP preserves active plugin MCPs and global scope", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-preserve-plugins-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  const bundles = join(root, "resources", "marketplace");
  const pluginBundle = join(bundles, "plugins", "plugin-with-mcp");
  const mcpDir = join(bundles, "mcp");
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(pluginBundle, { recursive: true });
  await mkdir(mcpDir, { recursive: true });
  await writeFile(join(pluginBundle, "plugin.json"), JSON.stringify({
    id: "plugin-with-mcp",
    name: "Plugin With MCP",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
  }));
  await writeFile(join(pluginBundle, "mcp.json"), JSON.stringify({
    mcpServers: {
      plugin_companion: {
        command: "${VIBEHARNESS_TEST_PLUGIN_MCP_CMD}",
      },
    },
  }));
  await writeFile(join(mcpDir, "extra-mcp.json"), JSON.stringify({
    description: "Extra official MCP",
    server: {
      command: "${VIBEHARNESS_TEST_EXTRA_MCP_CMD}",
    },
  }));
  await writeFile(join(bundles, "index.json"), JSON.stringify({
    version: 1,
    items: [
      {
        id: "plugin-with-mcp",
        type: "plugin",
        name: "Plugin With MCP",
        description: "Plugin with companion MCP",
        category: "开发工具",
        source: "builtin",
        tags: [],
        version: "1.0.0",
        entry: "plugins/plugin-with-mcp",
        entryKind: "dir",
      },
      {
        id: "extra-mcp",
        type: "mcp",
        name: "Extra MCP",
        description: "Extra MCP",
        category: "开发工具",
        source: "builtin",
        tags: [],
        version: "1.0.0",
        entry: "mcp/extra-mcp.json",
        entryKind: "file",
      },
    ],
  }));

  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  const server = await startServer({
    port: 0,
    mcpHomeDirectory: home,
    marketplaceDirectory: bundles,
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const installPlugin = await fetch(baseUrl + "/api/marketplace/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "plugin", id: "plugin-with-mcp" }),
    });
    expect(installPlugin.status).toBe(200);

    const installMcp = await fetch(baseUrl + "/api/marketplace/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "mcp", id: "extra-mcp" }),
    });
    expect(installMcp.status).toBe(200);

    // Installed MCP goes to global home/.vibeharness/mcp.json, never workspace/.vibeharness/mcp.json.
    expect(await readFile(join(home, ".vibeharness", "mcp.json"), "utf8")).toContain("extra-mcp");
    expect(await readFile(join(workspace, ".vibeharness", "mcp.json"), "utf8").then(() => true, () => false)).toBe(false);

    // Active plugin companion MCP must remain loaded alongside the newly installed MCP.
    const mcpSnap = await fetch(baseUrl + "/api/mcp").then((res) => res.json()) as {
      servers: Record<string, { status: string }>;
    };
    expect(mcpSnap.servers.plugin_companion?.status).toBe("unconfigured");
    expect(mcpSnap.servers["extra-mcp"]?.status).toBe("unconfigured");
  } finally {
    await server.close();
  }
}, 20_000);
