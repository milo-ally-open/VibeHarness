import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listManagedMarketplaceEntries } from "./managedEntries.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("managed marketplace listing joins ownership markers with local Skill and MCP state", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-market-mine-"));
  roots.push(root);
  const markers = join(root, "markers");
  const skills = join(root, "skills");
  const home = join(root, "home");
  await mkdir(join(skills, "installed-skill"), { recursive: true });
  await mkdir(markers, { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(skills, "installed-skill", "SKILL.md"),
    "---\nname: Installed locally\ndescription: User-owned metadata.\n---\nBody");
  await mkdir(join(home, ".vibeharness"), { recursive: true });
  await writeFile(join(home, ".vibeharness", "mcp.json"), JSON.stringify({
    mcpServers: { "configured-mcp": { command: "local-mcp" } },
  }));
  await writeFile(join(markers, "skill-installed-skill.json"), JSON.stringify({
    id: "installed-skill", type: "skill", source: "clawhub", version: "2.1.0",
  }));
  await writeFile(join(markers, "skill-missing-skill.json"), JSON.stringify({
    id: "missing-skill", type: "skill", source: "community",
  }));
  await writeFile(join(markers, "mcp-configured-mcp.json"), JSON.stringify({
    id: "configured-mcp", type: "mcp", source: "builtin",
  }));
  await writeFile(join(markers, "mcp-missing-mcp.json"), JSON.stringify({
    id: "missing-mcp", type: "mcp", source: "official",
  }));
  await writeFile(join(markers, "skill-malformed.json"), "not json");

  const entries = await listManagedMarketplaceEntries({
    markerDirectory: markers,
    skillsDirectory: skills,
    homeDirectory: home,
    mcpStatuses: {
      "configured-mcp": { status: "ready", toolCount: 3, oauthAuthorized: true },
    },
  });

  expect(entries).toEqual([
    expect.objectContaining({
      id: "configured-mcp", type: "mcp", installed: true, managed: true, source: "builtin",
      mcpStatus: "ready", toolCount: 3, oauthAuthorized: true,
    }),
    expect.objectContaining({
      id: "installed-skill", type: "skill", name: "Installed locally",
      description: "User-owned metadata.", version: "2.1.0", installed: true, managed: true,
    }),
    expect.objectContaining({
      id: "missing-mcp", type: "mcp", installed: false, managed: true,
    }),
    expect.objectContaining({
      id: "missing-skill", type: "skill", name: "missing-skill", installed: false, managed: true,
    }),
  ]);
});

test("managed marketplace listing rejects symlinked Skill directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-market-mine-link-"));
  roots.push(root);
  const markers = join(root, "markers");
  const skills = join(root, "skills");
  const outside = join(root, "outside");
  await mkdir(markers, { recursive: true });
  await mkdir(skills, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "SKILL.md"), "Secret");
  await writeFile(join(markers, "skill-linked.json"), JSON.stringify({
    id: "linked", type: "skill", source: "official",
  }));
  try {
    await symlink(outside, join(skills, "linked"), "junction");
  } catch {
    return;
  }

  const entries = await listManagedMarketplaceEntries({
    markerDirectory: markers,
    skillsDirectory: skills,
    homeDirectory: root,
  });
  expect(entries).toEqual([expect.objectContaining({ id: "linked", installed: false, managed: true })]);
});
