import type { Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export interface ResolvedWorkspacePath {
  readonly path: string;
  readonly info?: Stats;
  readonly symbolicLink: boolean;
}

export async function resolveWorkspacePath(
  workspaceRoot: string,
  protectedRoot: string,
  requestedPath: string,
  options: { readonly allowMissing?: boolean } = {},
): Promise<ResolvedWorkspacePath> {
  if (!requestedPath.trim() || isAbsolute(requestedPath)) {
    throw new Error("Path must be workspace-relative.");
  }
  const lexicalTarget = resolve(workspaceRoot, requestedPath);
  const canonicalWorkspaceRoot = await realpath(workspaceRoot);
  const canonicalProtectedRoot = await realpath(protectedRoot).catch(() => resolve(protectedRoot));
  if (!within(workspaceRoot, lexicalTarget)) {
    throw new Error("Path must stay inside the task workspace.");
  }
  if (sameWorkspacePath(lexicalTarget, workspaceRoot) || sameWorkspacePath(lexicalTarget, canonicalWorkspaceRoot)) {
    const rootInfo = await lstat(canonicalWorkspaceRoot).catch(() => undefined);
    if (within(canonicalProtectedRoot, canonicalWorkspaceRoot)) {
      throw new Error("Agent implementation files are protected.");
    }
    return {
      path: canonicalWorkspaceRoot,
      ...(rootInfo === undefined ? {} : { info: rootInfo }),
      symbolicLink: rootInfo?.isSymbolicLink() ?? false,
    };
  }

  let info: Stats | undefined;
  try {
    info = await lstat(lexicalTarget);
  } catch (error) {
    if (!isMissing(error) || options.allowMissing !== true) throw error;
  }

  let ancestor = info ? dirname(lexicalTarget) : lexicalTarget;
  while (true) {
    try {
      const actualAncestor = await realpath(ancestor);
      const actualPath = resolve(actualAncestor, relative(ancestor, lexicalTarget));
      if (!within(canonicalWorkspaceRoot, actualAncestor) || !within(canonicalWorkspaceRoot, actualPath)) {
        throw new Error("Resolved path escapes the task workspace.");
      }
      const symbolicLink = info?.isSymbolicLink() ?? false;
      const target = info && !symbolicLink ? await realpath(lexicalTarget) : actualPath;
      if (!within(canonicalWorkspaceRoot, target)) {
        throw new Error("Resolved path escapes the task workspace.");
      }
      if (within(canonicalProtectedRoot, target)) {
        throw new Error("Agent implementation files are protected.");
      }
      return { path: target, ...(info === undefined ? {} : { info }), symbolicLink };
    } catch (error) {
      if (!isMissing(error) || !options.allowMissing) throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw error;
      ancestor = parent;
    }
  }
}

export function sameWorkspacePath(left: string, right: string): boolean {
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
