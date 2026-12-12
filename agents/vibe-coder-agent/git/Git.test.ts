import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  commitGitChanges,
  createGitBranch,
  getGitDiff,
  getGitStatus,
  GitUnavailableError,
  listGitBranches,
  listGitCommits,
  stageGitPaths,
  unstageGitPaths,
} from "./Git.js";

const execFileAsync = promisify(execFile);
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

test("Git staging, commit history, and branch operations use workspace-scoped arguments", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-write-"));
  try {
    await execFileAsync("git", ["init", root]);
    await execFileAsync("git", ["-C", root, "config", "user.name", "VibeHarness Test"]);
    await execFileAsync("git", ["-C", root, "config", "user.email", "test@example.invalid"]);
    await writeFile(join(root, "--safe path.txt"), "new content\n", "utf8");

    await stageGitPaths(root, ["--safe path.txt"]);
    let status = await getGitStatus(root);
    expect(status.files[0]?.index).toBe("A");
    await unstageGitPaths(root, ["--safe path.txt"]);
    status = await getGitStatus(root);
    expect(status.files[0]?.untracked).toBe(true);
    await stageGitPaths(root, ["--safe path.txt"]);

    const commit = await commitGitChanges(root, "Add safe path file");
    expect(commit.subject).toBe("Add safe path file");
    expect((await listGitCommits(root, 5))[0]?.hash).toBe(commit.hash);

    await createGitBranch(root, "feature/preview");
    const branches = await listGitBranches(root);
    expect(branches.find((branch) => branch.current)?.name).toBe("feature/preview");
    await expect(stageGitPaths(root, ["../outside.txt"])).rejects.toThrow("escapes the workspace");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
