import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

const roots: string[] = [];
const keys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "VIBEHARNESS_HOME",
  "XDG_DATA_HOME",
  "USERPROFILE",
  "HOME",
] as const;
const previous = new Map(keys.map((key) => [key, process.env[key]]));

afterEach(async () => {
  for (const key of keys) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("skills API lists available sources and reads one selected entry", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-skills-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  const builtin = join(root, "resources", "builtin-skills");
  const projectEntry = join(workspace, ".vibeharness", "skills", "project-guide");
  const builtinEntry = join(builtin, "base-guide");
  await mkdir(projectEntry, { recursive: true });
  await mkdir(builtinEntry, { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(projectEntry, "SKILL.md"),
    "---\nname: project-guide\ndescription: Workspace-authored procedure\n---\nProject body");
  await writeFile(join(builtinEntry, "SKILL.md"),
    "---\nname: base-guide\ndescription: Packaged procedure\n---\nBuilt-in body");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_HOME = home;
  process.env.XDG_DATA_HOME = join(root, "data");
  process.env.USERPROFILE = home;
  process.env.HOME = home;

  const server = await startServer({ port: 0, builtinSkillsDirectory: builtin });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const response = await fetch(`${baseUrl}/api/skills`);
    expect(response.status).toBe(200);
    const list = await response.json() as {
      skills: Array<{ name: string; source: string; body?: string; absolutePath: string }>;
    };
    expect(list.skills.map(({ name, source }) => [name, source])).toEqual([
      ["base-guide", "builtin"],
      ["project-guide", "project"],
    ]);
    expect(list.skills.every((entry) => entry.body === undefined)).toBe(true);
    expect(list.skills.find((entry) => entry.name === "project-guide")?.absolutePath)
      .toBe(join(projectEntry, "SKILL.md"));

    const detail = await fetch(`${baseUrl}/api/skills?name=project-guide`);
    expect((await detail.json() as { skill: { body: string } }).skill.body).toBe("Project body");
    const missing = await fetch(`${baseUrl}/api/skills?name=unknown`);
    expect(missing.status).toBe(404);
  } finally {
    await server.close();
  }
}, 20_000);

test("skills hot-reload broadcasts SSE skills-changed and updates /api/skills for distilled and manual skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-skills-hotreload-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  const builtin = join(root, "resources", "builtin-skills");
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(home, { recursive: true }),
    mkdir(builtin, { recursive: true }),
  ]);
  process.env.VIBEHARNESS_HOME = home;
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  process.env.USERPROFILE = home;
  process.env.HOME = home;

  const server = await startServer({ port: 0, builtinSkillsDirectory: builtin });
  const eventsController = new AbortController();
  let pump: Promise<void> | undefined;
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const eventsResponse = await fetch(`${baseUrl}/api/events`, { signal: eventsController.signal });
    expect(eventsResponse.status).toBe(200);
    const reader = eventsResponse.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    pump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) buffer += decoder.decode(value, { stream: true });
        }
      } catch {
        // Expected on abort when test closes.
      }
    })();
    const sawSkillsChanged = async (): Promise<void> => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if (buffer.includes("event: skills-changed")) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`Expected skills-changed SSE event, got:\n${buffer}`);
    };

    const distilledDir = join(workspace, ".vibeharness", "learning", "skills", "local-video-access");
    await mkdir(distilledDir, { recursive: true });
    await writeFile(
      join(distilledDir, "SKILL.md"),
      "---\nname: local-video-access\ndescription: Inspect local videos\norigin: learned\nstatus: tentative\n---\nSteps",
    );
    await sawSkillsChanged();

    const afterDistill = await (await fetch(`${baseUrl}/api/skills`)).json() as {
      skills: Array<{ name: string; source: string; origin: string }>;
    };
    expect(afterDistill.skills.some((s) => s.name === "local-video-access" && s.origin === "learned")).toBe(true);

    buffer = "";
    const manualDir = join(home, ".vibeharness", "skills", "manual-hot-skill");
    await mkdir(manualDir, { recursive: true });
    await writeFile(
      join(manualDir, "SKILL.md"),
      "---\nname: manual-hot-skill\ndescription: Added directly to skill dir\n---\nBody",
    );
    await sawSkillsChanged();

    const afterManual = await (await fetch(`${baseUrl}/api/skills`)).json() as {
      skills: Array<{ name: string; source: string; origin: string }>;
    };
    expect(afterManual.skills.some((s) => s.name === "manual-hot-skill" && s.source === "user")).toBe(true);
  } finally {
    eventsController.abort();
    await server.close();
    await pump;
  }
}, 20_000);
