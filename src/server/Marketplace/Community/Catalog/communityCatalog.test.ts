import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMcpConfigFile } from "@vibeharness/agent";
import { createCommunityCatalog } from "./communityCatalog.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setup() {
  const homeDirectory = await mkdtemp(join(tmpdir(), "vibeharness-community-market-"));
  roots.push(homeDirectory);
  const skillsDirectory = join(homeDirectory, ".vibeharness", "skills");
  const markerDirectory = join(homeDirectory, "config", "marketplace");
  const files = new Map([
    ["a000001", JSON.stringify({ type: "skill", name: "Demo Skill" })],
    ["a000002", JSON.stringify({
      type: "mcp",
      name: "Community MCP",
      server: { url: "https://example.test/mcp" },
      requiresEnv: ["COMMUNITY_MCP_TOKEN"],
    })],
    ["a000003", JSON.stringify({ type: "plugin", name: "Incompatible plugin" })],
    ["a000004", JSON.stringify({ type: "skill", name: "Invalid path" })],
  ]);
  const tree = {
    tree: [
      { type: "blob", path: "skills/demo-skill/item.json", sha: "a000001" },
      { type: "blob", path: "skills/demo-skill/SKILL.md", sha: "a000005" },
      { type: "blob", path: "mcp/demo-server/item.json", sha: "a000002" },
      { type: "blob", path: "plugins/unsafe-plugin/item.json", sha: "a000003" },
      { type: "blob", path: "plugins/unsafe-plugin/unsafe-plugin.ts", sha: "a000006" },
      { type: "blob", path: "skills/../escape/item.json", sha: "a000004" },
      { type: "blob", path: "skills/demo-skillish/SKILL.md", sha: "a000005" },
    ],
  };
  const fetch = async (url: string) => {
    if (url.includes("git/trees")) return Response.json(tree);
    const sha = url.match(/\/blobs\/([^/]+)\//)?.[1];
    const body = sha === "a000005" ? "---\nname: Demo\n---\nCommunity Skill details." : files.get(sha ?? "");
    return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
  };
  return {
    homeDirectory,
    skillsDirectory,
    markerDirectory,
    catalog: createCommunityCatalog({
      fetch,
      repository: { owner: "test", name: "catalog" },
      wait: async () => undefined,
    }),
  };
}

test("community catalog validates repository items and excludes official duplicates", async () => {
  const { catalog, homeDirectory, skillsDirectory, markerDirectory } = await setup();
  const result = await catalog.list({
    homeDirectory,
    skillsDirectory,
    markerDirectory,
    officialIds: new Set(["skill:demo-skill"]),
  });

  expect(result.entries.map(({ id, type }) => `${type}:${id}`)).toEqual([
    "mcp:demo-server",
    "plugin:unsafe-plugin",
  ]);
  expect(result.entries.find(({ type }) => type === "plugin")).toMatchObject({
    installable: false,
    installed: false,
    managed: false,
  });
  expect(result.entries.find(({ type }) => type === "mcp")).toMatchObject({
    envReady: false,
    installable: true,
  });
});

test("community skill detail strips frontmatter and reuses the repository cache", async () => {
  const { catalog, homeDirectory, skillsDirectory, markerDirectory } = await setup();
  const detail = await catalog.detail({ type: "skill", id: "demo-skill", homeDirectory });
  expect(detail.detail).toBe("Community Skill details.");

  const cached = await catalog.list({ homeDirectory, skillsDirectory, markerDirectory });
  expect(cached.entries).toHaveLength(3);
});

test("community details reject unsafe ids and unknown entries", async () => {
  const { catalog, homeDirectory } = await setup();
  await expect(catalog.detail({ type: "skill", id: "../escape", homeDirectory }))
    .rejects.toMatchObject({ statusCode: 400 });
  await expect(catalog.detail({ type: "skill", id: "missing", homeDirectory }))
    .rejects.toMatchObject({ statusCode: 404 });
});

test("a failed refresh falls back to cached community metadata", async () => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "vibeharness-community-cache-"));
  roots.push(homeDirectory);
  let fail = false;
  const tree = {
    tree: [
      { type: "blob", path: "skills/demo/item.json", sha: "a000007" },
      { type: "blob", path: "skills/demo/SKILL.md", sha: "a000008" },
    ],
  };
  const catalog = createCommunityCatalog({
    repository: { owner: "test", name: "cache" },
    wait: async () => undefined,
    fetch: async (url) => {
      if (fail) throw new Error("network unavailable");
      if (url.includes("git/trees")) return Response.json(tree);
      const sha = url.match(/\/blobs\/([^/]+)\//)?.[1];
      return new Response(sha === "a000007" ? JSON.stringify({ type: "skill", name: "Cached" }) : "body");
    },
  });
  const skillsDirectory = join(homeDirectory, "skills");
  const markerDirectory = join(homeDirectory, "markers");
  expect((await catalog.list({ homeDirectory, skillsDirectory, markerDirectory })).entries[0]?.name).toBe("Cached");
  fail = true;
  expect((await catalog.list({ homeDirectory, skillsDirectory, markerDirectory, refresh: true })).entries[0]?.name)
    .toBe("Cached");
});

test("community Skills install transactionally and refuse to replace unmanaged files", async () => {
  const { catalog, homeDirectory, skillsDirectory, markerDirectory } = await setup();
  const result = await catalog.install({
    type: "skill",
    id: "demo-skill",
    homeDirectory,
    skillsDirectory,
    markerDirectory,
  });
  expect(result).toMatchObject({ type: "skill", overwritten: false });
  expect(await Bun.file(join(skillsDirectory, "demo-skill", "SKILL.md")).text())
    .toContain("Community Skill details.");
  expect(await Bun.file(join(markerDirectory, "skill-demo-skill.json")).json()).toMatchObject({
    source: "community",
    version: "0.0.0",
  });

  const second = await mkdtemp(join(tmpdir(), "vibeharness-community-unmanaged-"));
  roots.push(second);
  const unmanagedSkills = join(second, "skills");
  await mkdir(join(unmanagedSkills, "demo-skill"), { recursive: true });
  await writeFile(join(unmanagedSkills, "demo-skill", "SKILL.md"), "authored locally");
  await expect(catalog.install({
    type: "skill",
    id: "demo-skill",
    homeDirectory: second,
    skillsDirectory: unmanagedSkills,
    markerDirectory: join(second, "markers"),
  })).rejects.toMatchObject({ statusCode: 409 });
  expect(await Bun.file(join(unmanagedSkills, "demo-skill", "SKILL.md")).text()).toBe("authored locally");
});

test("community MCP install preserves unrelated servers and community plugins remain blocked", async () => {
  const { catalog, homeDirectory, skillsDirectory, markerDirectory } = await setup();
  await mkdir(join(homeDirectory, ".vibeharness"), { recursive: true });
  await Bun.write(join(homeDirectory, ".vibeharness", "mcp.json"), JSON.stringify({
    mcpServers: { local: { command: "local-mcp" } },
  }));
  await catalog.install({
    type: "mcp",
    id: "demo-server",
    homeDirectory,
    skillsDirectory,
    markerDirectory,
  });
  expect(await readMcpConfigFile(homeDirectory)).toMatchObject({
    local: { command: "local-mcp" },
    "demo-server": { url: "https://example.test/mcp" },
  });
  expect(await Bun.file(join(markerDirectory, "mcp-demo-server.json")).json())
    .toMatchObject({ source: "community" });

  await expect(catalog.install({
    type: "plugin",
    id: "unsafe-plugin",
    homeDirectory,
    skillsDirectory,
    markerDirectory,
  })).rejects.toMatchObject({ statusCode: 422 });
});
