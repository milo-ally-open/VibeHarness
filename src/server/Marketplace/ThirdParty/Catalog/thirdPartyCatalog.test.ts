import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createThirdPartyCatalog } from "./thirdPartyCatalog.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("third-party catalog merges sources, reports partial failure, and fetches remote search pages", async () => {
  const requested: string[] = [];
  const catalog = createThirdPartyCatalog({
    retries: 0,
    wait: async () => undefined,
    fetch: async (url) => {
      requested.push(url);
      if (url.startsWith("https://claw.test/api/v1/skills?")) {
        return Response.json({ items: [{
          slug: "popular-skill",
          displayName: "Popular Skill",
          summary: "From ClawHub",
          stats: { downloads: 100 },
          latestVersion: { version: "1.2.0" },
        }], nextCursor: "next-claw" });
      }
      if (url.startsWith("https://skill.test/api/skills?")) {
        throw new Error("SkillHub temporarily unavailable");
      }
      if (url.startsWith("https://claw.test/api/v1/search?")) {
        return Response.json({ results: [
          { slug: "native-result", source: "clawhub", install: { kind: "clawhub" } },
          { slug: "other-source", source: "other", install: { kind: "other" } },
        ] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    clawHubBaseUrl: "https://claw.test",
    skillHubBaseUrl: "https://skill.test",
  });
  const input = {
    homeDirectory: tmpdir(),
    skillsDirectory: join(tmpdir(), "vibeharness-third-party-list-skills"),
    markerDirectory: join(tmpdir(), "vibeharness-third-party-list-markers"),
  };

  const listed = await catalog.list(input);
  expect(listed.entries.map((entry) => entry.id)).toEqual(["clawhub-popular-skill"]);
  expect(listed.sources).toEqual({ clawhub: "ok", skillhub: "failed" });
  expect(listed.nextCursors).toEqual({ clawhub: "next-claw" });

  const searched = await catalog.list(input, { query: "native" , source: "clawhub" });
  expect(searched.entries.map((entry) => entry.id)).toEqual(["clawhub-native-result"]);
  expect(requested.some((url) => url.includes("q=native"))).toBe(true);
});

test("third-party pagination advances only sources that still have a cursor", async () => {
  const requested: string[] = [];
  const catalog = createThirdPartyCatalog({
    retries: 0,
    wait: async () => undefined,
    clawHubBaseUrl: "https://claw.test",
    skillHubBaseUrl: "https://skill.test",
    fetch: async (url) => {
      requested.push(url);
      if (url.startsWith("https://claw.test/api/v1/skills?")) {
        return Response.json({ items: [{ slug: "page-two" }] });
      }
      if (url.startsWith("https://skill.test/api/skills?")) {
        return Response.json({ code: 0, data: { total: 0, skills: [] } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const page = await catalog.list({
    homeDirectory: tmpdir(),
    skillsDirectory: join(tmpdir(), "third-party-pagination-skills"),
    markerDirectory: join(tmpdir(), "third-party-pagination-markers"),
  }, { cursors: { clawhub: "cursor-2" } });

  expect(page.entries.map((entry) => entry.id)).toEqual(["clawhub-page-two"]);
  expect(requested).toHaveLength(1);
  expect(requested[0]).toContain("cursor=cursor-2");
});

test("third-party install verifies file checksums and refuses unmanaged target collisions", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-third-party-install-"));
  roots.push(root);
  const skillsDirectory = join(root, "skills");
  const markerDirectory = join(root, "markers");
  const content = "---\nname: Safe Skill\n---\nInstalled safely.\n";
  const sha256 = createHash("sha256").update(content).digest("hex");
  const catalog = createThirdPartyCatalog({
    retries: 0,
    wait: async () => undefined,
    clawHubBaseUrl: "https://claw.test",
    skillHubBaseUrl: "https://skill.test",
    fetch: async (url) => {
      if (url === "https://skill.test/api/v1/skills/safe-skill") {
        return Response.json({ skill: { slug: "safe-skill", name: "Safe Skill", version: "1.0.0" } });
      }
      if (url === "https://skill.test/api/v1/skills/safe-skill/files") {
        return Response.json({ files: [{ path: "SKILL.md", size: content.length, sha256 }] });
      }
      if (url === "https://skill.test/api/v1/skills/safe-skill/file?path=SKILL.md") {
        return new Response(content);
      }
      if (url.startsWith("https://claw.test/")) return Response.json({ items: [] });
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const installed = await catalog.install({
    id: "skillhub-safe-skill",
    skillsDirectory,
    markerDirectory,
  });
  expect(installed).toEqual({ id: "skillhub-safe-skill", type: "skill", overwritten: false });
  expect(await readFile(join(skillsDirectory, "skillhub-safe-skill", "SKILL.md"), "utf8"))
    .toBe(content);
  expect(JSON.parse(await readFile(join(markerDirectory, "skill-skillhub-safe-skill.json"), "utf8")))
    .toMatchObject({ id: "skillhub-safe-skill", source: "thirdparty", version: "1.0.0" });

  const unmanaged = join(skillsDirectory, "skillhub-unmanaged");
  await mkdir(unmanaged, { recursive: true });
  await writeFile(join(unmanaged, "SKILL.md"), "Keep me");
  await expect(catalog.install({
    id: "skillhub-unmanaged",
    skillsDirectory,
    markerDirectory,
  })).rejects.toThrow("exists and is not third-party managed");
  expect(await readFile(join(unmanaged, "SKILL.md"), "utf8")).toBe("Keep me");
});

test("third-party install rejects a checksum mismatch without leaving a partial skill", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-third-party-checksum-"));
  roots.push(root);
  const skillsDirectory = join(root, "skills");
  const markerDirectory = join(root, "markers");
  const catalog = createThirdPartyCatalog({
    retries: 0,
    wait: async () => undefined,
    clawHubBaseUrl: "https://claw.test",
    skillHubBaseUrl: "https://skill.test",
    fetch: async (url) => {
      if (url === "https://skill.test/api/v1/skills/bad-checksum") {
        return Response.json({ skill: { slug: "bad-checksum", name: "Bad", version: "1" } });
      }
      if (url === "https://skill.test/api/v1/skills/bad-checksum/files") {
        return Response.json({ files: [{ path: "SKILL.md", size: 1, sha256: "0".repeat(64) }] });
      }
      if (url === "https://skill.test/api/v1/skills/bad-checksum/file?path=SKILL.md") {
        return new Response("x");
      }
      if (url.startsWith("https://claw.test/")) return Response.json({ items: [] });
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  await expect(catalog.install({
    id: "skillhub-bad-checksum",
    skillsDirectory,
    markerDirectory,
  })).rejects.toThrow("Checksum mismatch");
  await expect(readFile(join(skillsDirectory, "skillhub-bad-checksum", "SKILL.md"), "utf8"))
    .rejects.toThrow();
});
