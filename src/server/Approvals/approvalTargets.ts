import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import {
  buildWorkspaceFolderEntries,
  resolveFolderPathTarget,
  type WorkspaceFolderEntry,
} from "../../kernel/workspace/Folders/workspaceFolders.js";

export interface ApprovalTargetVersion {
  readonly path: string;
  readonly version: string;
}

const VERSIONED_FILE_TOOLS = new Set([
  "write",
  "edit",
  "multi_edit",
  "delete_file",
  "move_file",
]);

/** Capture the exact workspace files an approval preview depends on. */
export async function captureApprovalTargetVersions(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  tool: string,
  input: unknown,
): Promise<readonly ApprovalTargetVersion[] | undefined> {
  if (!VERSIONED_FILE_TOOLS.has(tool)) return undefined;
  const args = asRecord(input);
  const requested = targetEntries(tool, args);
  if (requested.length === 0) return undefined;

  const folders = typeof workspaceOrFolders === "string"
    ? buildWorkspaceFolderEntries([workspaceOrFolders])
    : workspaceOrFolders;
  if (!folders.length) return undefined;

  const anchorRoot = await realpath(resolve(folders[0]!.path));
  const protectedRoot = resolve(dirname(anchorRoot), ".vibeharness-preview-protected");
  const targets = new Map<string, string>();
  for (const item of requested) {
    const resolved = await resolveFolderPathTarget(folders, protectedRoot, item.path, {
      ...(item.folder ? { folder: item.folder } : {}),
      allowMissing: true,
    });
    const actual = await realpath(resolved.path).catch((error: unknown) => {
      if (isMissing(error)) return resolved.path;
      throw error;
    });
    if (!isWithin(resolved.canonicalFolderRoot, actual)) {
      throw new Error("Approval target resolves outside the workspace.");
    }
    const key = process.platform === "win32" ? actual.toLowerCase() : actual;
    targets.set(key, actual);
  }

  const versions = await Promise.all([...targets.values()].map(async (path) => ({
    path,
    version: await digestFile(path),
  })));
  return versions.sort((left, right) => left.path.localeCompare(right.path));
}

export function sameApprovalTargetVersions(
  left: readonly ApprovalTargetVersion[] | undefined,
  right: readonly ApprovalTargetVersion[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.length === right.length && left.every((target, index) =>
    target.path === right[index]?.path && target.version === right[index]?.version);
}

function targetEntries(
  tool: string,
  args: Record<string, unknown>,
): Array<{ readonly path: string; readonly folder?: string }> {
  const topFolder = typeof args.folder === "string" && args.folder.trim() ? args.folder : undefined;
  if (tool === "move_file") {
    const entries: Array<{ readonly path: string; readonly folder?: string }> = [];
    const fromFolder = typeof args.fromFolder === "string" && args.fromFolder.trim()
      ? args.fromFolder
      : topFolder;
    const toFolder = typeof args.toFolder === "string" && args.toFolder.trim()
      ? args.toFolder
      : topFolder;
    if (typeof args.from === "string") {
      entries.push({ path: args.from, ...(fromFolder ? { folder: fromFolder } : {}) });
    }
    if (typeof args.to === "string") {
      entries.push({ path: args.to, ...(toFolder ? { folder: toFolder } : {}) });
    }
    return entries;
  }
  if (tool === "multi_edit") {
    const edits = Array.isArray(args.edits) ? args.edits : [];
    const seen = new Set<string>();
    const entries: Array<{ readonly path: string; readonly folder?: string }> = [];
    for (const value of edits) {
      const edit = asRecord(value);
      const path = edit.path ?? args.path;
      if (typeof path !== "string") continue;
      const editFolder = typeof edit.folder === "string" && edit.folder.trim()
        ? edit.folder
        : topFolder;
      const key = `${editFolder ?? ""}\0${path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ path, ...(editFolder ? { folder: editFolder } : {}) });
    }
    return entries;
  }
  return typeof args.path === "string"
    ? [{ path: args.path, ...(topFolder ? { folder: topFolder } : {}) }]
    : [];
}

function digestFile(path: string): Promise<string> {
  return new Promise((resolveDigest, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk: string | Buffer) => hash.update(chunk));
    stream.once("error", (error: NodeJS.ErrnoException) => {
      if (isMissing(error)) resolveDigest("missing");
      else reject(error);
    });
    stream.once("end", () => resolveDigest(hash.digest("hex")));
  });
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as NodeJS.ErrnoException).code === "ENOENT";
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== "..");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}
