import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { workspaceGitEnvironment } from "./gitEnvironment.js";
import {
  commitGitChanges,
  amendGitCommit,
  applyGitStash,
  createGitBranch,
  deleteGitBranch,
  dropGitStash,
  discardGitPaths,
  getGitDiff,
  getGitCommitDetail,
  getStagedCommitContext,
  getGitStatus,
  GitUnavailableError,
  listGitBranches,
  listGitCommits,
  listGitStashes,
  pullGitChanges,
  pushGitChanges,
  renameGitBranch,
  saveGitStash,
  stageGitPaths,
  unstageGitPaths,
} from "./git.js";

const executeFile = promisify(execFile);
const execFileAsync = (file: string, args: string[]) =>
  executeFile(file, args, { env: workspaceGitEnvironment(process.env) });

test("workspace Git ignores inherited repository and index overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-environment-"));
  const intended = join(root, "intended");
  const other = join(root, "other");
  const keys = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CONFIG_COUNT",
    "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  try {
    for (const repo of [intended, other]) {
      await mkdir(repo);
      await execFileAsync("git", ["init", "-q", repo]);
      await writeFile(join(repo, "file.txt"), "initial\n");
      await execFileAsync("git", ["-C", repo, "add", "file.txt"]);
      await execFileAsync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
        "-c", "commit.gpgsign=false", "commit", "-qm", "initial"]);
      await writeFile(join(repo, "file.txt"), "changed\n");
    }
    try {
      process.env.GIT_DIR = join(other, ".git");
      process.env.GIT_WORK_TREE = other;
      process.env.GIT_INDEX_FILE = join(other, ".git", "index");
      process.env.GIT_CONFIG_COUNT = "1";
      process.env.GIT_CONFIG_KEY_0 = "core.worktree";
      process.env.GIT_CONFIG_VALUE_0 = other;

      const sanitized = workspaceGitEnvironment({ git_dir: "other", GIT_SSH_COMMAND: "ssh", GIT_AUTHOR_NAME: "Test" });
      expect(sanitized).toEqual({ GIT_SSH_COMMAND: "ssh", GIT_AUTHOR_NAME: "Test" });
      expect(workspaceGitEnvironment({
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "core.worktree",
        GIT_CONFIG_VALUE_0: other,
        GIT_CONFIG_KEY_1: "http.https://example.invalid/.extraheader",
        GIT_CONFIG_VALUE_1: "test-header",
      })).toEqual({
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://example.invalid/.extraheader",
        GIT_CONFIG_VALUE_0: "test-header",
      });
      expect(await realpath((await getGitStatus(intended)).root)).toBe(await realpath(intended));
      await stageGitPaths(intended, ["file.txt"]);
    } finally {
      for (const key of keys) {
        const value = previous.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    const staged = async (repo: string) =>
      (await execFileAsync("git", ["-C", repo, "diff", "--cached", "--name-only"])).stdout.trim();
    expect(await staged(intended)).toBe("file.txt");
    expect(await staged(other)).toBe("");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
let repository = "";

beforeAll(async () => {
  repository = await mkdtemp(join(tmpdir(), "vibeharness-git-"));
  await execFileAsync("git", ["init", repository]);
  await execFileAsync("git", ["-C", repository, "config", "user.name", "VibeHarness Test"]);
  await execFileAsync("git", ["-C", repository, "config", "user.email", "test@example.invalid"]);
  await writeFile(join(repository, "tracked.txt"), "before\n", "utf8");
  await execFileAsync("git", ["-C", repository, "add", "tracked.txt"]);
  await execFileAsync("git", ["-C", repository, "commit", "-m", "initial"]);
  await writeFile(join(repository, "tracked.txt"), "after\n", "utf8");
  await writeFile(join(repository, "new file.txt"), "untracked\n", "utf8");
});

afterAll(async () => {
  if (repository) await rm(repository, { recursive: true, force: true });
});

async function createWriteRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-write-"));
  await execFileAsync("git", ["init", root]);
  await execFileAsync("git", ["-C", root, "config", "user.name", "VibeHarness Test"]);
  await execFileAsync("git", ["-C", root, "config", "user.email", "test@example.invalid"]);
  return root;
}

test("Git status and diff stay scoped to changed workspace files", async () => {
  const status = await getGitStatus(repository);

  expect(status.root).toBe(resolve(repository));
  expect(status.branch.length).toBeGreaterThan(0);
  expect(status.files).toContainEqual({
    path: "tracked.txt",
    index: " ",
    worktree: "M",
    untracked: false,
  });
  expect(status.files).toContainEqual({
    path: "new file.txt",
    index: "?",
    worktree: "?",
    untracked: true,
  });
  expect(await getGitDiff(repository, "tracked.txt")).toContain("+after");
  await expect(getGitDiff(repository, "../outside.txt")).rejects.toBeInstanceOf(GitUnavailableError);
});

test("refreshing status does not rewrite the Git index", async () => {
  const root = await createWriteRepository();
  try {
    const tracked = join(root, "tracked.txt");
    await writeFile(tracked, "unchanged\n");
    await execFileAsync("git", ["-C", root, "add", "tracked.txt"]);
    await execFileAsync("git", ["-C", root, "commit", "-m", "initial"]);
    const index = join(root, ".git", "index");
    const before = await readFile(index);
    await utimes(tracked, new Date("2001-01-01"), new Date("2001-01-01"));
    expect((await getGitStatus(root)).files).toEqual([]);
    expect(await readFile(index)).toEqual(before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("status preserves rename sources and history supports paging", async () => {
  const root = await createWriteRepository();
  try {
    await writeFile(join(root, "old name.txt"), "content\n");
    await execFileAsync("git", ["-C", root, "add", "."]);
    await execFileAsync("git", ["-C", root, "commit", "-m", "first"]);
    await execFileAsync("git", ["-C", root, "mv", "old name.txt", "new name.txt"]);
    const status = await getGitStatus(root);
    expect(status.files).toHaveLength(1);
    expect(status.files[0]).toMatchObject({ path: "new name.txt", originalPath: "old name.txt", index: "R" });
    expect(await getGitDiff(root, "new name.txt", true)).toContain("rename from old name.txt");
    await unstageGitPaths(root, ["new name.txt"]);
    expect((await getGitStatus(root)).files.every((file) => file.untracked || !file.index.trim())).toBe(true);
    await execFileAsync("git", ["-C", root, "add", "-A"]);
    await execFileAsync("git", ["-C", root, "commit", "-m", "second"]);
    const all = await listGitCommits(root);
    expect((await listGitCommits(root, 1, 1))[0]?.hash).toBe(all[1]?.hash);
    await expect(listGitCommits(root, 1, -1)).rejects.toThrow("Invalid Git history offset");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("stash and branch management preserve work and reject unsafe deletion", async () => {
  const root = await createWriteRepository();
  try {
    await writeFile(join(root, "tracked.txt"), "before\n");
    await execFileAsync("git", ["-C", root, "add", "."]);
    await execFileAsync("git", ["-C", root, "commit", "-m", "initial"]);
    await writeFile(join(root, "tracked.txt"), "after\n");
    await writeFile(join(root, "untracked.txt"), "new\n");
    await saveGitStash(root, "work in progress", true);
    expect((await getGitStatus(root)).files).toHaveLength(0);
    const [stash] = await listGitStashes(root);
    expect(stash?.subject).toContain("work in progress");
    await applyGitStash(root, stash!.hash);
    expect((await getGitStatus(root)).files).toHaveLength(2);
    expect(await listGitStashes(root)).toHaveLength(1);
    await dropGitStash(root, stash!.hash);
    expect(await listGitStashes(root)).toHaveLength(0);
    await createGitBranch(root, "feature");
    await renameGitBranch(root, "feature", "renamed");
    await expect(deleteGitBranch(root, "renamed")).rejects.toBeInstanceOf(GitUnavailableError);
    const current = (await getGitStatus(root)).branch;
    expect(current).toBe("renamed");
    await createGitBranch(root, "other");
    await deleteGitBranch(root, "renamed");
    expect((await listGitBranches(root)).some((branch) => branch.name === "renamed")).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("amend checks the reviewed HEAD before rewriting a commit", async () => {
  const root = await createWriteRepository();
  try {
    await writeFile(join(root, "file.txt"), "content\n");
    await execFileAsync("git", ["-C", root, "add", "."]);
    const initial = await commitGitChanges(root, "initial");
    await expect(amendGitCommit(root, "updated", "0".repeat(40))).rejects.toBeInstanceOf(GitUnavailableError);
    await amendGitCommit(root, "updated", initial.hash);
    expect((await listGitCommits(root, 1))[0]?.subject).toBe("updated");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Git commit details return the selected commit patch and reject options", async () => {
  const [commit] = await listGitCommits(repository);
  const detail = await getGitCommitDetail(repository, commit!.hash);
  expect(detail.commit.hash).toBe(commit!.hash);
  expect(detail.commit.subject).toBe("initial");
  expect(detail.patch).toContain("+before");
  expect(detail.patch).not.toContain("+after");
  await expect(getGitCommitDetail(repository, "--all")).rejects.toThrow("full Git commit ID");
});

test("Git staging and unstaging stay scoped to validated workspace paths", async () => {
  const root = await createWriteRepository();
  try {
    await writeFile(join(root, "--safe path.txt"), "new content\n", "utf8");

    await stageGitPaths(root, ["--safe path.txt"]);
    let status = await getGitStatus(root);
    expect(status.files[0]?.index).toBe("A");
    await unstageGitPaths(root, ["--safe path.txt"]);
    status = await getGitStatus(root);
    expect(status.files[0]?.untracked).toBe(true);
    await expect(stageGitPaths(root, ["../outside.txt"]))
      .rejects.toThrow("escapes the workspace");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("staged commit context includes only staged changes and recent commit subjects", async () => {
  const root = await createWriteRepository();
  try {
    await writeFile(join(root, "feature.ts"), "export const enabled = true;\n", "utf8");
    await stageGitPaths(root, ["feature.ts"]);

    const context = await getStagedCommitContext(root);
    expect(context.recentSubjects).toEqual([]);
    expect(context.statText).toContain("feature.ts");
    expect(context.patchText).toContain("+export const enabled = true;");

    await writeFile(join(root, "unstaged.txt"), "not staged\n", "utf8");
    const secondContext = await getStagedCommitContext(root);
    expect(secondContext.patchText).not.toContain("unstaged.txt");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Git commits, history, and branches use workspace-scoped arguments", async () => {
  const root = await createWriteRepository();
  try {
    await writeFile(join(root, "--safe path.txt"), "new content\n", "utf8");
    await stageGitPaths(root, ["--safe path.txt"]);

    const commit = await commitGitChanges(root, "Add safe path file");
    expect(commit.subject).toBe("Add safe path file");
    expect((await listGitCommits(root, 5))[0]?.hash).toBe(commit.hash);

    await createGitBranch(root, "feature/preview");
    const branches = await listGitBranches(root);
    expect(branches.find((branch) => branch.current)?.name).toBe("feature/preview");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Git discard stays scoped and remote sync uses upstream-safe defaults", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-remote-"));
  const remote = join(root, "remote.git");
  const clone = join(root, "clone");
  const author = ["-c", "user.name=VibeHarness Test", "-c", "user.email=test@example.invalid"];
  try {
    await execFileAsync("git", ["init", "--initial-branch=master", join(root, "repo")]);
    const repository = join(root, "repo");
    await execFileAsync("git", ["-C", repository, "config", "user.name", "VibeHarness Test"]);
    await execFileAsync("git", ["-C", repository, "config", "user.email", "test@example.invalid"]);
    await writeFile(join(repository, "tracked.txt"), "committed\n", "utf8");
    await execFileAsync("git", ["-C", repository, "add", "tracked.txt"]);
    await execFileAsync("git", ["-C", repository, "commit", "-m", "initial"]);
    await execFileAsync("git", ["init", "--bare", "--initial-branch=master", remote]);
    await execFileAsync("git", ["-C", repository, "remote", "add", "origin", remote]);
    await pushGitChanges(repository);

    await writeFile(join(repository, "tracked.txt"), "discard this edit\n", "utf8");
    await writeFile(join(repository, "untracked.txt"), "discard this file\n", "utf8");
    await discardGitPaths(repository, ["tracked.txt", "untracked.txt"]);
    expect((await Bun.file(join(repository, "tracked.txt")).text()).replace(/\r\n/g, "\n"))
      .toBe("committed\n");
    expect(await Bun.file(join(repository, "untracked.txt")).exists()).toBe(false);

    await execFileAsync("git", ["clone", remote, clone]);
    await execFileAsync("git", ["-C", clone, "config", "user.name", "VibeHarness Test"]);
    await execFileAsync("git", ["-C", clone, "config", "user.email", "test@example.invalid"]);
    await writeFile(join(clone, "remote.txt"), "from remote\n", "utf8");
    await execFileAsync("git", ["-C", clone, ...author, "add", "remote.txt"]);
    await execFileAsync("git", ["-C", clone, ...author, "commit", "-m", "remote change"]);
    await execFileAsync("git", ["-C", clone, ...author, "push"]);

    expect((await pullGitChanges(repository)).length).toBeGreaterThan(0);
    expect((await Bun.file(join(repository, "remote.txt")).text()).replace(/\r\n/g, "\n"))
      .toBe("from remote\n");
    expect((await getGitStatus(repository)).upstream).toBe("origin/master");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
