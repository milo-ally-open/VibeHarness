import { readdir, realpath, stat, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const IGNORED_ENTRY_NAMES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".vibeharness",
  ".vibeharness-cache",
  "node_modules",
  "dist",
  "build",
  "out",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  ".next",
  ".turbo",
  ".cache",
]);
const MAX_PREVIEW_BYTES = 1_048_576;

export interface WorkspaceEntry {
  readonly name: string;
  readonly path: string;
  readonly type: "directory" | "file";
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function resolveWorkspacePath(root: string, path: string): Promise<string> {
  if (isAbsolute(path)) throw new TypeError("Workspace paths must be relative.");
  const target = resolve(root, path);
  if (!isWithin(root, target)) throw new TypeError("Workspace path escapes the workspace root.");

  const actual = await realpath(target);
  if (!isWithin(root, actual)) throw new TypeError("Resolved workspace path escapes the workspace root.");
  return actual;
}

async function listWorkspaceFilesCanonical(
  root: string,
  directory = "",
): Promise<readonly WorkspaceEntry[]> {
  const target = directory ? await resolveWorkspacePath(root, directory) : root;
  const targetInfo = await stat(target);
  if (!targetInfo.isDirectory()) throw new TypeError("Workspace path is not a directory.");

  const entries = await readdir(target, { withFileTypes: true });
  const result: WorkspaceEntry[] = [];
  const symlinksToVerify: Array<{ readonly name: string; readonly childPath: string }> = [];

  for (const entry of entries) {
    if (entry.isDirectory() && IGNORED_ENTRY_NAMES.has(entry.name)) continue;
    const childPath = directory ? `${directory}/${entry.name}` : entry.name;

    // `target` is already canonical and contained inside `root`, so regular non-symlink
    // children returned by readdir({ withFileTypes: true }) cannot escape the root.
    if (!entry.isSymbolicLink()) {
      if (entry.isDirectory()) {
        result.push({ name: entry.name, path: childPath, type: "directory" });
        continue;
      }
      if (entry.isFile()) {
        result.push({ name: entry.name, path: childPath, type: "file" });
        continue;
      }
    }

    symlinksToVerify.push({ name: entry.name, childPath });
  }

  const VERIFY_CONCURRENCY = 8;
  for (let offset = 0; offset < symlinksToVerify.length; offset += VERIFY_CONCURRENCY) {
    const batch = symlinksToVerify.slice(offset, offset + VERIFY_CONCURRENCY);
    const verified = await Promise.all(batch.map(async ({ name, childPath }) => {
      let child: string;
      try {
        child = await resolveWorkspacePath(root, childPath);
      } catch {
        // Symlinks that leave the workspace stay invisible to the workspace browser.
        return undefined;
      }
      let childInfo;
      try {
        childInfo = await stat(child);
      } catch {
        return undefined;
      }
      if (!childInfo.isDirectory() && !childInfo.isFile()) return undefined;
      if (childInfo.isDirectory() && IGNORED_ENTRY_NAMES.has(name)) return undefined;
      return {
        name,
        path: childPath,
        type: childInfo.isDirectory() ? "directory" : "file",
      } satisfies WorkspaceEntry;
    }));
    for (const item of verified) {
      if (item) result.push(item);
    }
  }

  return result.sort((left, right) => {
    if (left.type !== right.type) return left.type === "directory" ? -1 : 1;
    return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
  });
}

export async function listWorkspaceFiles(
  workspaceRoot: string,
  directory = "",
): Promise<readonly WorkspaceEntry[]> {
  const root = await realpath(resolve(workspaceRoot));
  return listWorkspaceFilesCanonical(root, directory);
}

export async function listWorkspaceFilePaths(
  workspaceRoot: string,
  limit = 20_000,
): Promise<readonly string[]> {
  const root = await realpath(resolve(workspaceRoot));
  const paths: string[] = [];
  const queue = [""];
  let cursor = 0;
  const DIRECTORY_CONCURRENCY = 8;

  while (cursor < queue.length && paths.length < limit) {
    const batch = queue.slice(cursor, cursor + DIRECTORY_CONCURRENCY);
    cursor += batch.length;
    const listings = await Promise.all(
      batch.map((directory) => listWorkspaceFilesCanonical(root, directory).catch(() => [])),
    );
    for (const entries of listings) {
      for (const entry of entries) {
        if (entry.type === "directory") {
          queue.push(entry.path);
        } else {
          paths.push(entry.path);
          if (paths.length >= limit) break;
        }
      }
      if (paths.length >= limit) break;
    }
  }

  return paths.sort((left, right) =>
    left.localeCompare(right, undefined, { sensitivity: "base" }),
  );
}

export async function readWorkspaceFile(
  workspaceRoot: string,
  path: string,
): Promise<{ readonly path: string; readonly content: string; readonly size: number }> {
  const root = await realpath(resolve(workspaceRoot));
  const target = await resolveWorkspacePath(root, path);
  const fileInfo = await stat(target);
  if (!fileInfo.isFile()) throw new TypeError("Workspace path is not a file.");
  if (fileInfo.size > MAX_PREVIEW_BYTES) {
    throw new RangeError(`File preview is limited to ${MAX_PREVIEW_BYTES} bytes.`);
  }

  const content = await readFile(target, "utf8");
  if (content.includes("\u0000")) throw new Error("Binary files cannot be previewed as text.");
  return { path, content, size: fileInfo.size };
}
