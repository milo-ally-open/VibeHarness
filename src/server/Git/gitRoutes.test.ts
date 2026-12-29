import { afterEach, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { startServer } from "../server.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const keys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_WORKSPACE_FOLDERS",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const previous = new Map(keys.map((key) => [key, process.env[key]]));

test("Git writes are exclusive per repository while reads and other repositories remain available", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-write-lock-"));
  roots.push(root);
  const repo = join(root, "repo");
  const other = join(root, "other");
  await Promise.all([mkdir(repo), mkdir(other)]);
  await Promise.all([execFileAsync("git", ["init", "-b", "main", repo]), execFileAsync("git", ["init", "-b", "main", other])]);
  await execFileAsync("git", ["-C", repo, "config", "user.name", "Test"]);
  await execFileAsync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
  await writeFile(join(repo, "file.txt"), "change");
  await writeFile(join(other, "other.txt"), "change");
  await execFileAsync("git", ["-C", repo, "add", "file.txt"]);
  const hook = join(repo, ".git", "hooks", "pre-commit");
  const started = join(repo, ".git", "commit-started");
  const release = join(repo, ".git", "commit-release");
  await writeFile(hook, '#!/bin/sh\n: > .git/commit-started\ni=0\nwhile [ ! -f .git/commit-release ]; do\n  i=$((i+1))\n  [ "$i" -lt 80 ] || exit 1\n  sleep 0.1\ndone\n', { mode: 0o755 });
  process.env.VIBEHARNESS_WORKSPACE_ROOT = repo;
  process.env.VIBEHARNESS_WORKSPACE_FOLDERS = JSON.stringify([
    { id: "repo", alias: "repo", path: repo }, { id: "other", alias: "other", path: other },
  ]);
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  const server = await startServer({ port: 0 });
  const base = `http://127.0.0.1:${server.port}`;
  const post = (route: string, body: object) => fetch(`${base}/api/git/${route}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const commit = post("commit", { folder: "repo", message: "Initial" });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await access(started).then(() => true, () => false)) { ready = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(ready).toBe(true);
    const busy = await post("stage-all", { folder: "repo" });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: "git_repository_busy" });
    expect((await fetch(`${base}/api/git/status?folder=repo`)).status).toBe(200);
    expect((await post("stage-all", { folder: "other" })).status).toBe(200);
    await writeFile(release, "");
    expect((await commit).status).toBe(200);
    expect((await post("commit", { folder: "repo", message: "" })).ok).toBe(false);
    expect((await post("stage-all", { folder: "repo" })).status).toBe(200);
  } finally {
    await writeFile(release, "");
    await commit.catch(() => undefined);
    await server.close();
  }
}, 30_000);

test("Git routes cannot operate on a parent repository through a registered subfolder", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-parent-git-"));
  roots.push(root);
  const repo = join(root, "repo");
  const nested = join(repo, "nested");
  await mkdir(nested, { recursive: true });
  await execFileAsync("git", ["init", "-b", "main", repo]);
  await writeFile(join(repo, "outside.txt"), "original");
  await execFileAsync("git", ["-C", repo, "add", "outside.txt"]);
  await execFileAsync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Initial"]);
  await writeFile(join(repo, "outside.txt"), "modified");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = nested;
  delete process.env.VIBEHARNESS_WORKSPACE_FOLDERS;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    for (const route of ["status", "log", "branches", "diff?path=outside.txt", "stashes"]) {
      const response = await fetch(`${base}/api/git/${route}`);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "git_root_required" });
    }
    for (const [route, body] of [
      ["stage-all", {}], ["discard", { paths: ["outside.txt"] }],
      ["commit", { message: "Unexpected" }], ["branch", { action: "create", name: "unexpected" }],
      ["push", {}],
    ] as const) {
      const response = await fetch(`${base}/api/git/${route}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      expect(response.status).toBe(409);
    }
    expect((await execFileAsync("git", ["-C", repo, "status", "--porcelain"])).stdout.trim()).toBe("M outside.txt");
    expect((await execFileAsync("git", ["-C", repo, "branch", "--show-current"])).stdout.trim()).toBe("main");
  } finally {
    await server.close();
  }
}, 30_000);

test("Git routes support a registered linked worktree without changing the main checkout", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-linked-worktree-"));
  roots.push(root);
  const repo = join(root, "repo");
  const worktree = join(root, "worktree");
  await mkdir(repo);
  await execFileAsync("git", ["init", "-b", "main", repo]);
  await writeFile(join(repo, "tracked.txt"), "initial");
  await execFileAsync("git", ["-C", repo, "add", "tracked.txt"]);
  await execFileAsync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Initial"]);
  await execFileAsync("git", ["-C", repo, "worktree", "add", "-b", "feature", worktree]);
  await writeFile(join(worktree, "tracked.txt"), "worktree change");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = worktree;
  delete process.env.VIBEHARNESS_WORKSPACE_FOLDERS;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const status = await fetch(`${base}/api/git/status`);
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ branch: "feature", files: [{ path: "tracked.txt" }] });
    const stage = await fetch(`${base}/api/git/stage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ paths: ["tracked.txt"] }),
    });
    expect(stage.status).toBe(200);
    expect((await execFileAsync("git", ["-C", worktree, "diff", "--cached", "--name-only"])).stdout.trim()).toBe("tracked.txt");
    expect((await execFileAsync("git", ["-C", repo, "status", "--porcelain"])).stdout.trim()).toBe("");
  } finally {
    await server.close();
  }
}, 30_000);

test("Git management deletes merged local branches through the HTTP route", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-delete-branch-"));
  roots.push(root);
  const workspace = join(root, "repo");
  await mkdir(workspace);
  await execFileAsync("git", ["init", "-b", "main", workspace]);
  await execFileAsync("git", ["-C", workspace, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "Initial"]);
  await execFileAsync("git", ["-C", workspace, "branch", "feature/test"]);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  delete process.env.VIBEHARNESS_WORKSPACE_FOLDERS;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const { repos } = await (await fetch(`${base}/api/git/repos`)).json() as { repos: { folderId: string }[] };
    const post = (name: string) => fetch(`${base}/api/git/manage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "branch-delete", folder: repos[0]!.folderId, name }),
    });
    const response = await post("feature/test");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const branches = await execFileAsync("git", ["-C", workspace, "branch", "--list", "feature/test"]);
    expect(branches.stdout.trim()).toBe("");
    expect((await post("main")).ok).toBe(false);
  } finally {
    await server.close();
  }
}, 20_000);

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
      error: "There are no changes to generate a commit message for.",
    });
  } finally {
    await server.close();
  }
}, 20_000);

test("Git routes expose equal repository switcher and target individual folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-multi-git-routes-"));
  roots.push(root);
  const repoA = join(root, "web");
  const repoB = join(root, "api");
  const docs = join(root, "docs");
  await Promise.all([mkdir(repoA), mkdir(repoB), mkdir(docs)]);
  await execFileAsync("git", ["init", repoA]);
  await execFileAsync("git", ["init", repoB]);
  await writeFile(join(repoA, "web.ts"), "export const web = 1;\n", "utf8");
  await writeFile(join(repoB, "api.ts"), "export const api = 2;\n", "utf8");

  process.env.VIBEHARNESS_WORKSPACE_ROOT = repoA;
  process.env.VIBEHARNESS_WORKSPACE_FOLDERS = JSON.stringify([
    { id: "web", alias: "web", path: repoA },
    { id: "api", alias: "api", path: repoB },
    { id: "docs", alias: "docs", path: docs },
  ]);
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const reposResponse = await fetch(`${baseUrl}/api/git/repos`);
    expect(reposResponse.status).toBe(200);
    expect(await reposResponse.json()).toEqual({
      repos: [
        expect.objectContaining({ folderId: "web", alias: "web", path: repoA, isRepo: true, changedCount: 1 }),
        expect.objectContaining({ folderId: "api", alias: "api", path: repoB, isRepo: true, changedCount: 1 }),
        expect.objectContaining({ folderId: "docs", alias: "docs", path: docs, isRepo: false, changedCount: 0 }),
      ],
    });

    const apiStatus = await fetch(`${baseUrl}/api/git/status?folder=api`);
    expect(apiStatus.status).toBe(200);
    expect(await apiStatus.json()).toMatchObject({
      files: [{ path: "api.ts", untracked: true }],
    });

    const stageApi = await fetch(`${baseUrl}/api/git/stage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder: "api", paths: ["api.ts"] }),
    });
    expect(stageApi.status).toBe(200);

    const stagedApiStatus = await fetch(`${baseUrl}/api/git/status?folder=api`);
    expect(await stagedApiStatus.json()).toMatchObject({
      files: [{ path: "api.ts", index: "A", untracked: false }],
    });
  } finally {
    await server.close();
  }
}, 20_000);

test("Git routes expose status, stage changes, and return the staged diff", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-routes-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  await execFileAsync("git", ["init", workspace]);
  await writeFile(join(workspace, "feature.ts"), "export const ready = true;\n", "utf8");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const initialStatus = await fetch(`${baseUrl}/api/git/status`);
    expect(initialStatus.status).toBe(200);
    expect(await initialStatus.json()).toMatchObject({
      files: [{ path: "feature.ts", untracked: true }],
    });

    const stageResponse = await fetch(`${baseUrl}/api/git/stage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paths: ["feature.ts"] }),
    });
    expect(stageResponse.status).toBe(200);
    expect(await stageResponse.json()).toEqual({ staged: true });

    const stagedStatus = await fetch(`${baseUrl}/api/git/status`);
    expect(await stagedStatus.json()).toMatchObject({
      files: [{ path: "feature.ts", index: "A", untracked: false }],
    });
    const diff = await fetch(`${baseUrl}/api/git/diff?path=feature.ts&staged=true`);
    expect(diff.status).toBe(200);
    expect(await diff.json()).toMatchObject({
      diff: expect.stringContaining("+export const ready = true;"),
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



test("Git branch route switches the requested branch in the selected composer folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-switch-branch-"));
  roots.push(root);
  const workspace = join(root, "repo");
  await mkdir(workspace);
  await execFileAsync("git", ["init", "-b", "main", workspace]);
  await execFileAsync("git", ["-C", workspace, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "Initial"]);
  await execFileAsync("git", ["-C", workspace, "branch", "testing-branch"]);

  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_WORKSPACE_FOLDERS = JSON.stringify([
    { id: "composer-repo", alias: "repo", path: workspace },
  ]);
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  const server = await startServer({ port: 0 });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/git/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "switch", name: "testing-branch", folder: "composer-repo" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ switched: true });
    const current = await execFileAsync("git", ["-C", workspace, "branch", "--show-current"]);
    expect(current.stdout.trim()).toBe("testing-branch");
  } finally {
    await server.close();
  }
}, 20_000);

test("Git branch route reports checkout conflicts without changing local work", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-switch-conflict-"));
  roots.push(root);
  const workspace = join(root, "repo");
  await mkdir(workspace);
  const git = (...args: string[]) => execFileAsync("git", ["-C", workspace, ...args]);
  await execFileAsync("git", ["init", "-b", "main", workspace]);
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.com");
  const file = join(workspace, "shared.txt");
  await writeFile(file, "initial\n");
  await git("add", "shared.txt");
  await git("commit", "-m", "Initial");
  await git("switch", "-c", "feature");
  await writeFile(file, "feature\n");
  await git("commit", "-am", "Feature");
  await git("switch", "main");
  await writeFile(file, "local edits\n");

  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  delete process.env.VIBEHARNESS_WORKSPACE_FOLDERS;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  const server = await startServer({ port: 0 });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/git/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "switch", name: "feature" }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "git_checkout_conflict" });
    expect((await git("branch", "--show-current")).stdout.trim()).toBe("main");
    expect((await git("diff", "--", "shared.txt")).stdout).toContain("+local edits");
  } finally {
    await server.close();
  }
}, 20_000);
