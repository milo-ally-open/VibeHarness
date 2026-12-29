import { execFile } from "node:child_process";
import { bundledToolExecutable, toolProcessEnvironment } from "../../runtimes/toolRuntime.js";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { workspaceGitEnvironment } from "./gitEnvironment.js";

const execFileAsync = promisify(execFile);

export type GitFileStatus = {
  readonly path: string;
  readonly originalPath?: string;
  readonly index: string;
  readonly worktree: string;
  readonly untracked: boolean;
};

export type GitStatus = {
  readonly root: string;
  readonly branch: string;
  readonly upstream: string;
  readonly ahead: number;
  readonly behind: number;
  readonly files: readonly GitFileStatus[];
};

export type GitCommit = {
  readonly hash: string;
  readonly shortHash: string;
  readonly author: string;
  readonly timestamp: number;
  readonly subject: string;
};

export type GitCommitDetail = {
  readonly commit: GitCommit;
  readonly body: string;
  readonly patch: string;
};

export type StagedCommitContext = {
  readonly recentSubjects: readonly string[];
  readonly statText: string;
  readonly patchText: string;
};

export type GitBranch = {
  readonly name: string;
  readonly hash: string;
  readonly upstream: string;
  readonly current: boolean;
};

export type GitStash = { readonly ref: string; readonly hash: string; readonly subject: string };

export async function listGitStashes(workspace: string): Promise<GitStash[]> {
  const root = await resolveGitRoot(workspace);
  const result = await runGit(root, ["stash", "list", "--format=%gd%x00%H%x00%gs"]);
  return result.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [ref = "", hash = "", subject = ""] = line.split("\0");
    return { ref, hash, subject };
  });
}

export async function saveGitStash(workspace: string, message: string, includeUntracked = false): Promise<void> {
  if (message.length > 500 || message.includes("\0")) throw new TypeError("Invalid stash message.");
  const root = await resolveGitRoot(workspace);
  const status = await getGitStatus(root);
  if (!status.files.some((file) => includeUntracked || !file.untracked)) {
    throw new GitUnavailableError("There are no eligible changes to stash.");
  }
  await runGit(root, ["stash", "push", ...(includeUntracked ? ["--include-untracked"] : []),
    ...(message.trim() ? ["-m", message.trim()] : [])]);
}

export async function applyGitStash(workspace: string, hash: string): Promise<void> {
  const stash = await findGitStash(workspace, hash);
  await runGit(workspace, ["stash", "apply", stash.hash]);
}

export async function dropGitStash(workspace: string, hash: string): Promise<void> {
  const stash = await findGitStash(workspace, hash);
  await runGit(workspace, ["stash", "drop", stash.ref]);
}

async function findGitStash(workspace: string, hash: string): Promise<GitStash> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash)) throw new TypeError("Invalid stash ID.");
  const stash = (await listGitStashes(workspace)).find((item) => item.hash === hash);
  if (!stash) throw new GitUnavailableError("The selected stash no longer exists.");
  return stash;
}

export async function fetchGitChanges(workspace: string): Promise<string> {
  const root = await resolveGitRoot(workspace);
  return summarizeCommand(await runGit(root, ["fetch"], { timeoutMs: 120_000, remote: true })) || "Fetched.";
}

export async function renameGitBranch(workspace: string, oldName: string, newName: string): Promise<void> {
  const root = await resolveGitRoot(workspace);
  await validateLocalBranch(root, oldName);
  await validateLocalBranch(root, newName);
  await runGit(root, ["branch", "-m", oldName, newName]);
}

export async function deleteGitBranch(workspace: string, name: string): Promise<void> {
  const root = await resolveGitRoot(workspace);
  await validateLocalBranch(root, name);
  // Git refuses to delete the checked-out branch or an unmerged branch.
  await runGit(root, ["branch", "-d", "--", name]);
}

async function validateLocalBranch(root: string, name: string): Promise<void> {
  if (!name || name.length > 200 || name.startsWith("-") || name.includes("\0") || name.includes("@{")) {
    throw new TypeError("Invalid local branch name.");
  }
  await runGit(root, ["check-ref-format", "--branch", name]);
}

export class GitUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitUnavailableError";
  }
}

export async function getGitStatus(workspace: string): Promise<GitStatus> {
  const rootResult = await runGit(workspace, ["rev-parse", "--show-toplevel"]);
  const root = resolve(rootResult.stdout.trim());
  // Status otherwise refreshes the index, which can trigger workspace watchers
  // and cause a new status request for every refresh.
  const statusResult = await runGit(root, ["status", "--porcelain=v1", "-z", "--branch"], { readOnly: true });
  const entries = statusResult.stdout.split("\0");
  const branchHeader = entries.find((entry) => entry.startsWith("## ")) ?? "## HEAD";
  const [branchPart, upstreamPart] = branchHeader.slice(3).replace(/^(?:No commits yet on |Initial commit on )/, "").split("...");
  const branch = branchPart?.split(" ")[0] || "HEAD";
  const upstream = upstreamPart?.split(" ")[0] ?? "";
  const ahead = Number(/ahead (\d+)/.exec(branchHeader)?.[1] ?? 0);
  const behind = Number(/behind (\d+)/.exec(branchHeader)?.[1] ?? 0);
  const files: GitFileStatus[] = [];

  for (let indexInOutput = 0; indexInOutput < entries.length; indexInOutput++) {
    const entry = entries[indexInOutput] ?? "";
    if (entry.length < 4 || entry.startsWith("## ")) continue;
    const index = entry[0] ?? " ";
    const worktree = entry[1] ?? " ";
    const renamed = index === "R" || index === "C" || worktree === "R" || worktree === "C";
    const originalPath = renamed ? entries[++indexInOutput] : undefined;
    files.push({
      path: entry.slice(3),
      ...(originalPath ? { originalPath } : {}),
      index,
      worktree,
      untracked: index === "?" && worktree === "?",
    });
  }

  return { root, branch, upstream, ahead, behind, files };
}

/** Inspect tracked changes across a repository with one Git invocation. */
export async function getGitRepositoryDiff(
  workspace: string,
  staged = false,
  summary = false,
): Promise<string> {
  const root = await resolveGitRoot(workspace);
  const args = ["diff", "--no-ext-diff", "--no-textconv"];
  if (staged) args.push("--cached");
  if (summary) args.push("--stat");
  args.push("--");
  return (await runGit(root, args)).stdout;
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

  const entry = status.files.find((file) => file.path === filePath);
  if (entry?.untracked && !staged) {
    const root = await realpath(status.root);
    const target = resolve(root, filePath);
    const resolvedTarget = await realpath(target);
    if (!isInside(root, resolvedTarget)) {
      throw new GitUnavailableError("The requested file resolves outside the workspace.");
    }
    const metadata = await stat(resolvedTarget);
    if (!metadata.isFile()) return "[untracked path is not a regular file]";
    if (metadata.size > 512 * 1024) return "[untracked file exceeds the 512 KiB diff limit]";
    const content = await readFile(resolvedTarget, "utf8");
    if (content.includes("\0")) return "[binary untracked file]";
    const lines = content.split(/\r?\n/);
    const added = lines.at(-1) === "" ? lines.slice(0, -1) : lines;
    const patch = [
      `diff --git a/${filePath} b/${filePath}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${filePath}`,
      `@@ -0,0 +1,${added.length} @@`,
      ...added.map((line) => `+${line}`),
    ];
    return patch.join("\n");
  }

  const args = ["diff", "--no-ext-diff", "--no-textconv"];
  if (staged) args.push("--cached");
  args.push("--", filePath, ...(entry?.originalPath ? [entry.originalPath] : []));
  const result = await runGit(status.root, args);
  return result.stdout;
}

export async function stageGitPaths(workspace: string, paths: unknown): Promise<void> {
  const safePaths = await validatePaths(workspace, paths);
  if (safePaths.length === 0) throw new TypeError("At least one workspace path is required.");
  await runGit(workspace, ["add", "--", ...safePaths]);
}

export async function unstageGitPaths(workspace: string, paths: unknown): Promise<void> {
  const safePaths = await validatePaths(workspace, paths);
  if (safePaths.length === 0) throw new TypeError("At least one workspace path is required.");
  const root = await resolveGitRoot(workspace);
  const status = await getGitStatus(root);
  const expanded = new Set(safePaths);
  for (const file of status.files) {
    if (expanded.has(file.path) && file.originalPath) expanded.add(file.originalPath);
  }
  const hasHead = await runGit(root, ["rev-parse", "--verify", "HEAD"]).then(() => true, () => false);
  if (hasHead) await runGit(root, ["restore", "--staged", "--", ...expanded]);
  else await runGit(root, ["rm", "--cached", "-r", "--", ...expanded]);
}

export async function stageAllGitChanges(workspace: string): Promise<void> {
  await runGit(await resolveGitRoot(workspace), ["add", "-A", "--", "."]);
}

export async function discardGitPaths(workspace: string, paths: unknown): Promise<void> {
  const safePaths = await validatePaths(workspace, paths);
  if (safePaths.length === 0) throw new TypeError("At least one workspace path is required.");

  const status = await getGitStatus(workspace);
  const untrackedPaths = new Set(
    status.files.filter((file) => file.untracked).map((file) => file.path.replace(/\\/g, "/")),
  );
  const untracked = safePaths.filter((candidate) => {
    const path = candidate.replace(/\\/g, "/");
    return [...untrackedPaths].some((entry) => entry === path || entry.startsWith(`${path}/`));
  });
  const tracked = safePaths.filter((candidate) => !untracked.includes(candidate));
  const root = await resolveGitRoot(workspace);

  if (untracked.length) await runGit(root, ["clean", "-fd", "--", ...untracked]);
  if (tracked.length) await runGit(root, ["restore", "--worktree", "--", ...tracked]);
}

export async function commitGitChanges(workspace: string, message: string): Promise<GitCommit> {
  const text = message.trim();
  if (!text || text.length > 8_000) throw new TypeError("Commit message must contain 1–8000 characters.");
  const root = await resolveGitRoot(workspace);
  await runGit(root, ["commit", "-m", text]);
  const result = await runGit(root, ["log", "-1", "--format=%H%x00%h%x00%an%x00%at%x00%s"]);
  const [hash = "", shortHash = "", author = "", timestamp = "0", subject = text] = result.stdout.trim().split("\0");
  return { hash, shortHash, author, timestamp: Number(timestamp), subject };
}

export async function amendGitCommit(workspace: string, message: string, expectedHead: string): Promise<void> {
  const text = message.trim();
  if (!text || text.length > 8_000) throw new TypeError("Commit message must contain 1–8000 characters.");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(expectedHead)) throw new TypeError("Invalid commit ID.");
  const root = await resolveGitRoot(workspace);
  const head = (await runGit(root, ["rev-parse", "HEAD"])).stdout.trim();
  if (head !== expectedHead) throw new GitUnavailableError("HEAD changed. Refresh and review the latest commit before amending.");
  await runGit(root, ["commit", "--amend", "-m", text]);
}

export async function listGitCommits(workspace: string, limit = 30, skip = 0): Promise<GitCommit[]> {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1_000_000) throw new TypeError("Invalid Git history offset.");
  const root = await resolveGitRoot(workspace);
  const result = await runGit(root, [
    "log",
    `-${safeLimit}`,
    `--skip=${skip}`,
    "--format=%H%x00%h%x00%an%x00%at%x00%s",
  ]).catch((error: unknown) => {
    if (error instanceof GitUnavailableError && /does not have any commits yet|unknown revision or path/i.test(error.message)) {
      return { stdout: "", stderr: "" };
    }
    throw error;
  });
  return result.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [hash = "", shortHash = "", author = "", timestamp = "0", subject = ""] = line.split("\0");
    return { hash, shortHash, author, timestamp: Number(timestamp), subject };
  });
}

/** Read a committed patch using a full object ID from the workspace history. */
export async function getGitCommitDetail(workspace: string, hash: string): Promise<GitCommitDetail> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash)) {
    throw new TypeError("A full Git commit ID is required.");
  }
  const root = await resolveGitRoot(workspace);
  const metadata = await runGit(root, ["show", "--no-patch", "--format=%H%x00%h%x00%an%x00%at%x00%s%x00%b", hash, "--"]);
  const [id = "", shortHash = "", author = "", timestamp = "0", subject = "", body = ""] = metadata.stdout.split("\0");
  if (id.toLowerCase() !== hash.toLowerCase()) throw new GitUnavailableError("The requested object is not a commit.");
  const patch = await runGit(root, ["show", "--format=", "--first-parent", "--no-ext-diff", "--no-textconv", hash, "--"]);
  return { commit: { hash: id, shortHash, author, timestamp: Number(timestamp), subject }, body: body.trim(), patch: patch.stdout };
}

export async function getStagedCommitContext(workspace: string): Promise<StagedCommitContext> {
  const root = await resolveGitRoot(workspace);
  const status = await getGitStatus(root);
  if (!status.files.some((file) => file.index.trim())) {
    throw new GitUnavailableError("Stage at least one change before generating a commit message.");
  }
  const [statResult, patchResult, commits] = await Promise.all([
    runGit(root, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--stat"]),
    runGit(root, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "-U1"]),
    listGitCommits(root, 10),
  ]);
  return {
    recentSubjects: commits.map((commit) => commit.subject),
    statText: statResult.stdout,
    patchText: patchResult.stdout,
  };
}

export async function getCommitMessageContext(workspace: string): Promise<StagedCommitContext> {
  const root = await resolveGitRoot(workspace);
  const status = await getGitStatus(root);
  if (status.files.length === 0) {
    throw new GitUnavailableError("There are no changes to generate a commit message for.");
  }
  const hasStaged = status.files.some((file) => !file.untracked && Boolean(file.index.trim()));
  if (hasStaged) return getStagedCommitContext(root);

  const [statResult, patchResult, commits] = await Promise.all([
    runGit(root, ["diff", "--no-ext-diff", "--no-textconv", "--stat"]),
    runGit(root, ["diff", "--no-ext-diff", "--no-textconv", "-U1"]),
    listGitCommits(root, 10),
  ]);
  const untracked = status.files
    .filter((file) => file.untracked)
    .map((file) => `untracked: ${file.path}`)
    .join("\n");
  return {
    recentSubjects: commits.map((commit) => commit.subject),
    statText: [statResult.stdout.trim(), untracked].filter(Boolean).join("\n"),
    patchText: patchResult.stdout || untracked,
  };
}

export async function listGitBranches(workspace: string): Promise<GitBranch[]> {
  const root = await resolveGitRoot(workspace);
  const current = (await runGit(root, ["branch", "--show-current"])).stdout.trim();
  const result = await runGit(root, ["for-each-ref", "--format=%(refname:short)%09%(objectname)%09%(upstream:short)", "refs/heads"]);
  return result.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [name = "", hash = "", upstream = ""] = line.split("\t");
    return { name, hash, upstream, current: name === current };
  });
}

export async function createGitBranch(workspace: string, name: string): Promise<void> {
  const branch = name.trim();
  if (!branch || branch.length > 200) throw new TypeError("A valid branch name is required.");
  const root = await resolveGitRoot(workspace);
  await runGit(root, ["check-ref-format", "--branch", branch]);
  await runGit(root, ["switch", "-c", branch]);
}

export async function switchGitBranch(workspace: string, name: string): Promise<void> {
  const branch = name.trim();
  const root = await resolveGitRoot(workspace);
  await validateLocalBranch(root, branch);
  await runGit(root, ["switch", branch]);
}

export async function pullGitChanges(workspace: string): Promise<string> {
  const root = await resolveGitRoot(workspace);
  const status = await getGitStatus(root);
  if (!status.upstream) throw new GitUnavailableError("The current branch has no upstream branch.");
  const result = await runGit(root, ["pull", "--ff-only"], { timeoutMs: 120_000, remote: true });
  return summarizeCommand(result) || "Already up to date.";
}

export async function pushGitChanges(
  workspace: string,
  options: { readonly force?: boolean } = {},
): Promise<string> {
  const root = await resolveGitRoot(workspace);
  const status = await getGitStatus(root);
  if (status.branch === "HEAD") throw new GitUnavailableError("Cannot push from a detached HEAD.");

  const args = ["push"];
  if (options.force) args.push("--force-with-lease");
  if (!status.upstream) {
    const remote = await runGit(root, ["remote", "get-url", "origin"]).catch(() => null);
    if (!remote?.stdout.trim()) {
      throw new GitUnavailableError("No 'origin' remote is configured for this repository.");
    }
    args.push("--set-upstream", "origin", status.branch);
  }

  const result = await runGit(root, args, { timeoutMs: 120_000, remote: true });
  return summarizeCommand(result) || "Pushed.";
}

async function validatePaths(workspace: string, value: unknown): Promise<string[]> {
  if (!Array.isArray(value) || value.length > 200) throw new TypeError("paths must contain at most 200 entries.");
  const root = await resolveGitRoot(workspace);
  const validated: string[] = [];
  for (const candidate of value) {
    if (typeof candidate !== "string" || !candidate || candidate.includes("\0") || isAbsolute(candidate)) {
      throw new TypeError("Git paths must be non-empty workspace-relative paths.");
    }
    const target = resolve(root, candidate);
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) {
      throw new TypeError("Git path escapes the workspace.");
    }
    validated.push(candidate);
  }
  return validated;
}

/** Resolve the repository root using the same Git runtime and environment as other operations. */
export async function resolveGitRoot(workspace: string): Promise<string> {
  return resolve((await runGit(workspace, ["rev-parse", "--show-toplevel"])).stdout.trim());
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

function summarizeCommand(result: { readonly stdout: string; readonly stderr: string }): string {
  return `${result.stdout}${result.stderr}`.trim().slice(0, 2_000);
}

async function runGit(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs?: number; readonly remote?: boolean; readonly readOnly?: boolean } = {},
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  try {
    const readOnly = options.readOnly || ["diff", "show", "log", "status"].includes(args[0] ?? "");
    // Stash uses Git's internal pathspec magic when saving untracked files.
    const pathspecOptions = args[0] === "stash" ? [] : ["--literal-pathspecs"];
    return await execFileAsync(bundledToolExecutable("git") ?? "git", [...pathspecOptions, "-C", cwd, ...args], {
      encoding: "utf8",
      timeout: options.timeoutMs ?? 10_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: toolProcessEnvironment({
          ...workspaceGitEnvironment(process.env),
          ...(options.remote || readOnly ? {
          ...(options.remote ? { GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" } : {}),
          GIT_OPTIONAL_LOCKS: "0",
          } : {}),
      }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GitUnavailableError(message);
  }
}
