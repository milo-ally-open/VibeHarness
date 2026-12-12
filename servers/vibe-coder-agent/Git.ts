import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type GitFileStatus = {
  readonly path: string;
  readonly index: string;
  readonly worktree: string;
  readonly untracked: boolean;
};

export type GitStatus = {
  readonly root: string;
  readonly branch: string;
  readonly ahead: number;
  readonly behind: number;
  readonly files: readonly GitFileStatus[];
};

export class GitUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitUnavailableError";
  }
}

export async function getGitStatus(workspace: string): Promise<GitStatus> {
  const rootResult = await runGit(workspace, ["rev-parse", "--show-toplevel"]);
  const root = resolve(rootResult.stdout.trim());
  const statusResult = await runGit(root, ["status", "--porcelain=v1", "-z", "--branch"]);
  const entries = statusResult.stdout.split("\0");
  const branchHeader = entries.find((entry) => entry.startsWith("## ")) ?? "## HEAD";
  const branch = branchHeader.slice(3).split("...")[0] || "HEAD";
  const ahead = Number(/ahead (\d+)/.exec(branchHeader)?.[1] ?? 0);
  const behind = Number(/behind (\d+)/.exec(branchHeader)?.[1] ?? 0);
  const files: GitFileStatus[] = [];

  for (const entry of entries) {
    if (entry.length < 4 || entry.startsWith("## ")) continue;
    const index = entry[0] ?? " ";
    const worktree = entry[1] ?? " ";
    files.push({
      path: entry.slice(3),
      index,
      worktree,
      untracked: index === "?" && worktree === "?",
    });
  }

  return { root, branch, ahead, behind, files };
}

export async function getGitDiff(
  workspace: string,
  filePath: string,
  staged = false,
): Promise<string> {
  if (!filePath || filePath.includes("\0")) {
    throw new TypeError("A valid Git file path is required.");
  }

  const status = await getGitStatus(workspace);
  if (!status.files.some((file) => file.path === filePath)) {
    throw new GitUnavailableError("The requested path is not a changed file in this workspace.");
  }

  const args = ["diff", "--no-ext-diff", "--no-textconv"];
  if (staged) args.push("--cached");
  args.push("--", filePath);
  const result = await runGit(status.root, args);
  return result.stdout;
}

async function runGit(
  cwd: string,
  args: readonly string[],
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  try {
    return await execFileAsync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GitUnavailableError(message);
  }
}
