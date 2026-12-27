import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSkills } from "../../context/Skills/skills.js";
import { readMcpConfig } from "../../mcp/mcpConfig.js";
import { discoverAgentMarketplace } from "./agentMarketplace.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("discovers current agent skills, local marketplace plugins and MCP configurations", async () => {
  const root = await mkdtemp(join(tmpdir(), "agent-discovery-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  await mkdir(join(workspace, ".agents", "skills", "group", "review"), { recursive: true });
  await mkdir(join(workspace, ".agents", "plugins"), { recursive: true });
  await mkdir(join(workspace, ".codex"), { recursive: true });
  await mkdir(join(workspace, "plugins", "helper", ".codex-plugin"), { recursive: true });
  await mkdir(join(workspace, "plugins", "helper", "workflows", "plugin-review"), { recursive: true });
  await mkdir(home);
  const skill = join(workspace, ".agents", "skills", "group", "review", "SKILL.md");
  await writeFile(skill, "---\nname: review\ndescription: Review code\n---\nReview carefully.");
  await writeFile(join(workspace, ".agents", "plugins", "marketplace.json"), JSON.stringify({
    name: "local", plugins: [
      { name: "helper", source: { source: "local", path: "./plugins/helper" } },
      { name: "escape", source: "./../outside" },
    ],
  }));
  await writeFile(join(workspace, "plugins", "helper", ".codex-plugin", "plugin.json"),
    JSON.stringify({ name: "helper", version: "1.0.0", skills: "./workflows", mcpServers: "./servers.json" }));
  await writeFile(join(workspace, "plugins", "helper", "workflows", "plugin-review", "SKILL.md"),
    "---\nname: plugin-review\ndescription: Review from plugin\n---\nReview.");
  await writeFile(join(workspace, "plugins", "helper", "servers.json"),
    JSON.stringify({ mcpServers: { local: { command: "node", args: ["${PLUGIN_ROOT}/server.js"] } } }));
  await writeFile(join(workspace, ".codex", "config.toml"),
    '[mcp_servers.docs]\nurl = "https://example.com/mcp"\n');
  expect((await listSkills(workspace, home)).map((item) => item.name)).toContain("review");
  const plugins = await discoverAgentMarketplace(workspace, "workspace");
  expect(plugins.errors).toEqual([]);
  expect(plugins.extensions.map((item) => item.manifest.id)).toEqual(["helper"]);
  const config = await readMcpConfig({ workspaceRoot: workspace, homeDirectory: home });
  expect(config.errors).toEqual([]);
  expect(config.servers.docs?.url).toBe("https://example.com/mcp");
  const plugin = join(workspace, "plugins", "helper");
  expect((await listSkills(workspace, home, undefined, [plugin])).map((item) => item.name))
    .toContain("plugin-review");
  const bundled = await readMcpConfig({ workspaceRoot: workspace, homeDirectory: home, pluginRoots: [plugin] });
  expect(bundled.servers.local?.args?.[0]).toContain(plugin);
  await writeFile(skill, "---\nname: review\ndescription: Updated review\n---\nNew body.");
  expect((await listSkills(workspace, home))[0]?.description).toBe("Updated review");
  await rm(skill);
  expect(await listSkills(workspace, home)).toEqual([]);
});
