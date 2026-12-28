import { afterEach, expect, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  learningRootFor,
  readLearnedSkill,
  writeLearnedSkill,
} from "../../kernel/context/Learning/store.js";
import { startServer } from "../server.js";

const temporaryDirectories: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "VIBEHARNESS_HOME",
  "VIBEHARNESS_SELF_LEARNING",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(
  environmentKeys.map((key) => [key, process.env[key]]),
);

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })),
  );
});

test("learning routes persist the enable switch and expose the snapshot", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-learning-api-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_HOME = root;
  process.env.XDG_DATA_HOME = join(root, "data");
  delete process.env.VIBEHARNESS_SELF_LEARNING;

  let server = await startServer({ port: 0 });
  let baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const initial = await fetch(`${baseUrl}/api/learning`);
    expect(await initial.json()).toEqual({ enabled: false });

    const enabled = await fetch(`${baseUrl}/api/learning`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({ enabled: true });

    const snapshot = await fetch(`${baseUrl}/api/learning/items`);
    expect(snapshot.status).toBe(200);
    expect(await snapshot.json()).toMatchObject({ enabled: true, skills: [], guidelines: [] });

    const learningRoot = learningRootFor("project", workspace, root);
    await writeLearnedSkill(learningRoot, {
      name: "workspace-checks",
      description: "Keep checks local to this workspace",
      content: "## Steps\nRun workspace checks.",
      scope: "project",
      actor: "learner",
    });
    await mkdir(join(learningRoot, "history", "skill", "workspace-checks"), { recursive: true });
    await writeFile(join(learningRoot, "history", "skill", "workspace-checks", "1.md"), "previous revision");
    const skillAction = (action: string, scope = "project") => fetch(`${baseUrl}/api/learning/skill`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, scope, name: "workspace-checks" }),
    });

    const disabled = await skillAction("retire");
    expect(disabled.status).toBe(200);
    expect(await (await fetch(`${baseUrl}/api/learning/items`)).json()).toMatchObject({
      skills: [expect.objectContaining({
        name: "workspace-checks",
        status: "retired",
        editorPath: ".vibeharness/learning/skills/workspace-checks/SKILL.md",
      })],
    });
    const enabledSkill = await skillAction("reactivate");
    expect(enabledSkill.status).toBe(200);
    expect(await (await fetch(`${baseUrl}/api/learning/items`)).json()).toMatchObject({
      skills: [expect.objectContaining({ name: "workspace-checks", status: "active" })],
    });
    const globalSkillAction = await skillAction("delete", "user");
    expect(globalSkillAction.status).toBe(400);
    const deletedSkill = await skillAction("delete");
    expect(deletedSkill.status).toBe(200);
    expect(await deletedSkill.json()).toEqual({ ok: true });
    expect(await readLearnedSkill(learningRoot, "workspace-checks")).toBeNull();
    await expect(access(join(learningRoot, "history", "skill", "workspace-checks"))).rejects.toThrow();

    const invalid = await fetch(`${baseUrl}/api/learning`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: "yes" }),
    });
    expect(invalid.status).toBe(400);

    const missingSession = await fetch(`${baseUrl}/api/learning/consolidate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "missing-session" }),
    });
    expect(missingSession.status).toBe(404);

    const noSessionAvailable = await fetch(`${baseUrl}/api/learning/consolidate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(noSessionAvailable.status).toBe(200);
    expect(await noSessionAvailable.json()).toEqual({
      applied: [],
      rejected: [],
      scope: "project",
      reason: "no_session",
    });

    const invalidScope = await fetch(`${baseUrl}/api/learning/consolidate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "global" }),
    });
    expect(invalidScope.status).toBe(400);
  } finally {
    await server.close();
  }

  server = await startServer({ port: 0 });
  try {
    baseUrl = `http://127.0.0.1:${server.port}`;
    const restored = await fetch(`${baseUrl}/api/learning`);
    expect(await restored.json()).toEqual({ enabled: false });

    const userLearningRoot = learningRootFor("user", workspace, root);
    await mkdir(userLearningRoot, { recursive: true });
    const userProfile = join(userLearningRoot, "profile.json");
    await writeFile(userProfile, "user learning must remain");
    const deleted = await fetch(`${baseUrl}/api/learning/items`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ cleared: ["project"] });
    expect(await readFile(userProfile, "utf8")).toBe("user learning must remain");
  } finally {
    await server.close();
  }
}, 45_000);
