import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { getGitDiff, getGitStatus, GitUnavailableError } from "./Git.js";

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
