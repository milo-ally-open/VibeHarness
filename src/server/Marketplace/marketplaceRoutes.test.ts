import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";
import { createCommunityCatalog } from "./Community/Catalog/communityCatalog.js";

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
