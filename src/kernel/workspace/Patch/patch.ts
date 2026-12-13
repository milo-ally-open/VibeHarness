import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { readTextFile } from "../Files/textFile.js";

const MAX_PATCH_BYTES = 1024 * 1024;
const MAX_PATCH_FILES = 32;

export type PatchKind = "update" | "add" | "delete";

export interface PatchOperation {
  readonly kind: PatchKind;
  readonly path: string;
  readonly hunks: readonly { readonly oldLines: readonly string[]; readonly newLines: readonly string[] }[];
  readonly addedLines: readonly string[];
}

export interface PlannedPatchFile {
  readonly path: string;
  readonly target: string;
  readonly kind: PatchKind;
  readonly before: Buffer | null;
  readonly after: Buffer | null;
  readonly mode?: number;
}

export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatchError";
  }
}

export function parsePatch(text: string): PatchOperation[] {
  if (Buffer.byteLength(text, "utf8") > MAX_PATCH_BYTES) {
    throw new PatchError(`Patch exceeds the ${MAX_PATCH_BYTES}-byte limit.`);
  }
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const operations: PatchOperation[] = [];
  let current: {
    kind: PatchKind;
    path: string;
    hunks: Array<{ oldLines: string[]; newLines: string[] }>;
    addedLines: string[];
  } | undefined;
  let hunk: { oldLines: string[]; newLines: string[] } | undefined;
  let started = false;
  let ended = false;

  const finishHunk = (): void => {
    if (current && hunk) current.hunks.push(hunk);
    hunk = undefined;
  };
  const finishFile = (): void => {
    finishHunk();
    if (!current) return;
    if (current.kind === "update" && current.hunks.length === 0) {
      throw new PatchError(`${current.path}: update has no hunks.`);
    }
    operations.push(current);
    current = undefined;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line === "*** Begin Patch") {
      if (started) throw new PatchError("Patch contains a nested begin marker.");
      started = true;
      continue;
    }
    if (line === "*** End Patch") {
      finishFile();
      ended = true;
      break;
    }
    const operation = parseFileHeader(line);
    if (operation) {
      finishFile();
      current = { ...operation, hunks: [], addedLines: [] };
      continue;
    }
    if (!current) {
      if (line === "") continue;
      throw new PatchError(`Unexpected line outside a file section: ${line.slice(0, 80)}`);
    }
    if (current.kind === "add") {
      if (rawLine.startsWith("+")) current.addedLines.push(rawLine.slice(1));
      else if (line !== "") throw new PatchError(`${current.path}: added lines must start with '+'.`);
      continue;
    }
    if (current.kind === "delete") {
      if (line !== "") throw new PatchError(`${current.path}: delete sections cannot contain hunks.`);
      continue;
    }
    if (line.startsWith("@@")) {
      finishHunk();
      hunk = { oldLines: [], newLines: [] };
      continue;
    }
    if (!hunk) {
      if (line === "") continue;
      throw new PatchError(`${current.path}: hunk lines must follow an '@@' header.`);
    }
    if (rawLine.startsWith("+")) hunk.newLines.push(rawLine.slice(1));
    else if (rawLine.startsWith("-")) hunk.oldLines.push(rawLine.slice(1));
    else if (rawLine.startsWith(" ")) {
      const context = rawLine.slice(1);
      hunk.oldLines.push(context);
      hunk.newLines.push(context);
    } else if (line === "") {
      hunk.oldLines.push("");
      hunk.newLines.push("");
    } else {
      hunk.oldLines.push(rawLine);
      hunk.newLines.push(rawLine);
    }
  }

  if (!started) throw new PatchError("Patch is missing the begin marker.");
  if (!ended) throw new PatchError("Patch is missing the end marker.");
  if (operations.length === 0) throw new PatchError("Patch contains no file operations.");
  if (operations.length > MAX_PATCH_FILES) {
    throw new PatchError(`Patch exceeds the ${MAX_PATCH_FILES}-file limit.`);
  }
  const seen = new Set<string>();
  for (const operation of operations) {
    const key = process.platform === "win32" ? operation.path.toLowerCase() : operation.path;
    if (seen.has(key)) throw new PatchError(`${operation.path}: duplicate file operation.`);
    seen.add(key);
  }
  return operations;
}

function parseFileHeader(line: string): { kind: PatchKind; path: string } | undefined {
  for (const kind of ["update", "add", "delete"] as const) {
    const header = `*** ${kind === "update" ? "Update" : kind === "add" ? "Add" : "Delete"} File: `;
    if (line.startsWith(header)) {
      const path = line.slice(header.length).trim();
      if (!path) throw new PatchError("Patch file path cannot be empty.");
      return { kind, path };
    }
  }
  return undefined;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function resolvePatchPath(
  workspaceRoot: string,
  protectedRoot: string,
  requestedPath: string,
  allowMissing: boolean,
): Promise<string> {
  if (isAbsolute(requestedPath)) throw new PatchError("Patch paths must be workspace-relative.");
  const lexicalTarget = resolve(workspaceRoot, requestedPath);
  if (!within(workspaceRoot, lexicalTarget)) {
    throw new PatchError("Patch path escapes the task workspace.");
  }

  let canonicalTarget: string;
  try {
    canonicalTarget = await realpath(lexicalTarget);
  } catch (error) {
    if (!allowMissing || !isMissing(error)) throw error;
    let ancestor = lexicalTarget;
    while (true) {
      try {
        const canonicalAncestor = await realpath(ancestor);
        canonicalTarget = resolve(canonicalAncestor, relative(ancestor, lexicalTarget));
        break;
      } catch (ancestorError) {
        if (!isMissing(ancestorError)) throw ancestorError;
        const parent = resolve(ancestor, "..");
        if (parent === ancestor) throw ancestorError;
        ancestor = parent;
      }
    }
  }
  if (!within(workspaceRoot, canonicalTarget)) {
    throw new PatchError("Resolved patch path escapes the task workspace.");
  }
  if (within(protectedRoot, canonicalTarget)) {
    throw new PatchError("Agent implementation files are protected.");
  }
  return canonicalTarget;
}

function splitLines(text: string): {
  readonly lines: string[];
  readonly ending: "\n" | "\r\n";
  readonly trailingNewline: boolean;
} {
  const ending = text.includes("\r\n") ? "\r\n" : "\n";
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trailingNewline = normalized.endsWith("\n");
  const lines = normalized.split("\n");
  if (trailingNewline) lines.pop();
  return { lines, ending, trailingNewline };
}

function contextMatches(actual: string, expected: string, level: number): boolean {
  if (level === 0) return actual === expected;
  if (level === 1) return actual.trimEnd() === expected.trimEnd();
  return actual.trim() === expected.trim();
}

function applyHunks(path: string, content: string, hunks: PatchOperation["hunks"]): string {
  const source = splitLines(content);
  let lines = [...source.lines];
  let cursor = 0;
  for (let hunkIndex = 0; hunkIndex < hunks.length; hunkIndex += 1) {
    const hunk = hunks[hunkIndex]!;
    if (hunk.oldLines.length === 0) {
      throw new PatchError(`${path}: hunk ${hunkIndex + 1} has no context or removed lines.`);
    }
    let found = -1;
    for (let level = 0; level < 3 && found < 0; level += 1) {
      for (let start = cursor; start + hunk.oldLines.length <= lines.length; start += 1) {
        if (hunk.oldLines.every((line, offset) => contextMatches(lines[start + offset]!, line, level))) {
          found = start;
          break;
        }
      }
    }
    if (found < 0) {
      throw new PatchError(
        `${path}: hunk ${hunkIndex + 1} does not match the current file. `
        + "Re-read the file and regenerate the patch.",
      );
    }
    lines = [
      ...lines.slice(0, found),
      ...hunk.newLines,
      ...lines.slice(found + hunk.oldLines.length),
    ];
    cursor = found + hunk.newLines.length;
  }
  return `${lines.join(source.ending)}${source.trailingNewline ? source.ending : ""}`;
}

export async function planPatch(
  workspaceRoot: string,
  protectedRoot: string,
  patchText: string,
): Promise<PlannedPatchFile[]> {
  const operations = parsePatch(patchText);
  const plans: PlannedPatchFile[] = [];
  const seenTargets = new Set<string>();
  for (const operation of operations) {
    const target = await resolvePatchPath(
      workspaceRoot,
      protectedRoot,
      operation.path,
      operation.kind === "add",
    );
    const targetKey = process.platform === "win32" ? target.toLowerCase() : target;
    if (seenTargets.has(targetKey)) {
      throw new PatchError(`${operation.path}: multiple operations resolve to the same file.`);
    }
    seenTargets.add(targetKey);
    const info = await lstat(target).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (info?.isDirectory()) throw new PatchError(`${operation.path} is a directory.`);
    if (operation.kind === "add") {
      if (info) throw new PatchError(`${operation.path} already exists.`);
      plans.push({
        path: operation.path,
        target,
        kind: "add",
        before: null,
        after: Buffer.from(`${operation.addedLines.join("\n")}\n`, "utf8"),
      });
      continue;
    }
    if (!info?.isFile()) throw new PatchError(`${operation.path} does not exist as a regular file.`);
    const before = await readFile(target);
    if (operation.kind === "delete") {
      plans.push({ path: operation.path, target, kind: "delete", before, after: null, mode: info.mode });
      continue;
    }
    const source = await readTextFile(target);
    if (!source.ok) throw new PatchError(`${operation.path} cannot be safely edited (${source.reason}).`);
    const after = applyHunks(operation.path, source.file.content, operation.hunks);
    const storedAfter = `${source.file.bom ? "\uFEFF" : ""}${after}`;
    plans.push({
      path: operation.path,
      target,
      kind: "update",
      before,
      after: Buffer.from(storedAfter, "utf8"),
      mode: info.mode,
    });
  }
  return plans;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
