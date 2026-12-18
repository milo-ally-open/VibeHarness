import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { resolveWorkspacePath } from "../../kernel/workspace/Files/workspacePath.js";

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
  workspaceRoot: string,
  tool: string,
  input: unknown,
): Promise<readonly ApprovalTargetVersion[] | undefined> {
  if (!VERSIONED_FILE_TOOLS.has(tool)) return undefined;
  const args = asRecord(input);
  const requested = targetPaths(tool, args);
  if (requested.length === 0) return undefined;

  const root = await realpath(resolve(workspaceRoot));
  const protectedRoot = resolve(dirname(root), ".vibeharness-preview-protected");
  const targets = new Map<string, string>();
  for (const rawPath of requested) {
    const resolved = await resolveWorkspacePath(root, protectedRoot, rawPath, { allowMissing: true });
    const actual = await realpath(resolved.path).catch((error: unknown) => {
      if (isMissing(error)) return resolved.path;
      throw error;
    });
    if (!isWithin(root, actual)) throw new Error("Approval target resolves outside the workspace.");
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

function targetPaths(tool: string, args: Record<string, unknown>): string[] {
  if (tool === "move_file") {
    return [args.from, args.to].filter((path): path is string => typeof path === "string");
  }
  if (tool === "multi_edit") {
    const edits = Array.isArray(args.edits) ? args.edits : [];
    const paths = edits.flatMap((value) => {
      const edit = asRecord(value);
      const path = edit.path ?? args.path;
      return typeof path === "string" ? [path] : [];
    });
    return [...new Set(paths)];
  }
  return typeof args.path === "string" ? [args.path] : [];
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
