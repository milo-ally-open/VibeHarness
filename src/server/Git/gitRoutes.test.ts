import { afterEach, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { startServer } from "../server.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const keys = ["VIBEHARNESS_WORKSPACE_ROOT", "VIBEHARNESS_CONFIG_DIR", "XDG_DATA_HOME"] as const;
const previous = new Map(keys.map((key) => [key, process.env[key]]));

afterEach(async () => {
  for (const key of keys) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("commit message generation requires staged changes before requesting a model", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-message-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  await execFileAsync("git", ["init", workspace]);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/git/commit-message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "unused-model" }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: "Stage at least one change before generating a commit message.",
    });
  } finally {
    await server.close();
  }
}, 20_000);

test("commit message route passes staged context and returns a draft without committing", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-message-success-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  await execFileAsync("git", ["init", workspace]);
  await writeFile(join(workspace, "feature.ts"), "export const enabled = true;\n", "utf8");
  await execFileAsync("git", ["-C", workspace, "add", "feature.ts"]);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  let observedModel: string | undefined;
  let observedPatch = "";
  const server = await startServer({
    port: 0,
    commitMessageGenerator: async (input) => {
      observedModel = input.model;
      observedPatch = input.context.patchText ?? "";
      return "feat: add feature flag";
    },
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/git/commit-message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek:chat" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: "feat: add feature flag" });
    expect(observedModel).toBe("deepseek:chat");
    expect(observedPatch).toContain("+export const enabled = true;");
    const status = await execFileAsync("git", ["-C", workspace, "status", "--porcelain"]);
    expect(status.stdout.trim()).toContain("A  feature.ts");
  } finally {
    await server.close();
  }
}, 20_000);
