import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  lstat,
  readFile,
  readdir,
  realpath,
  readlink,
  rename,
  rmdir,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { ToolFileChange } from "@vibeharness/tool";
import { countTextChangeStats } from "../../workspace/Files/changeStats.js";

const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
const MAX_PROCESS_SNAPSHOT_BYTES = 512 * 1024 * 1024;
const MAX_PROCESS_SNAPSHOT_FILES = 25_000;
const PROCESS_SNAPSHOT_CONCURRENCY = 32;
const STAT_CACHE_MIN_FILES = 250;
const MAX_CACHED_SNAPSHOT_BYTES = 192 * 1024 * 1024;
const IGNORED_PROCESS_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".vibeharness",
  ".vibeharness-cache",
  ".meowcode",
  ".references",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  "coverage",
  "target",
  "__pycache__",
  ".venv",
  "venv",
]);
const writes = new Map<string, Promise<void>>();

interface CachedProcessFileSnapshot {
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly entry: WorkspaceSnapshotEntry;
  readonly byteWeight: number;
}

const processFileSnapshotCache = new Map<string, CachedProcessFileSnapshot>();
let cachedProcessSnapshotBytes = 0;

function cacheProcessFileSnapshot(
  target: string,
  size: number,
  mtimeMs: number,
  ctimeMs: number,
  entry: WorkspaceSnapshotEntry,
): void {
  const existing = processFileSnapshotCache.get(target);
  if (existing) {
    cachedProcessSnapshotBytes -= existing.byteWeight;
    processFileSnapshotCache.delete(target);
  }
  const byteWeight = entry.bytes?.byteLength ?? 0;
  if (byteWeight > MAX_SNAPSHOT_BYTES) return;
  while (cachedProcessSnapshotBytes + byteWeight > MAX_CACHED_SNAPSHOT_BYTES && processFileSnapshotCache.size > 0) {
    const oldestKey = processFileSnapshotCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = processFileSnapshotCache.get(oldestKey)!;
    cachedProcessSnapshotBytes -= oldest.byteWeight;
    processFileSnapshotCache.delete(oldestKey);
  }
  cachedProcessSnapshotBytes += byteWeight;
  processFileSnapshotCache.set(target, { size, mtimeMs, ctimeMs, entry, byteWeight });
}

class ProcessSnapshotLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProcessSnapshotLimitError";
  }
}

export type CheckpointFile = {
  readonly path: string;
  readonly workspaceRoot?: string;
  readonly before: SnapshotRef;
  readonly after: SnapshotRef;
  readonly restorable: boolean;
  readonly changed?: boolean;
  readonly added?: number;
  readonly removed?: number;
};

export type WorkspaceCheckpoint = {
  readonly id: string;
  readonly runId: string;
  readonly workspaceRoot: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly status: "pending" | "complete" | "restoring" | "restored";
  readonly files: readonly CheckpointFile[];
};

type SnapshotRef = string | null | "skipped";
type SnapshotKind = "file" | "symlink-file" | "symlink-directory";
type CheckpointFileEntry = {
  before: SnapshotRef;
  after: SnapshotRef;
  workspaceRoot?: string;
  relativePath?: string;
};
type CheckpointRecord = {
  id: string;
  runId: string;
  workspaceRoot: string;
  createdAt: string;
  updatedAt: string;
  status: "pending" | "complete" | "restoring" | "restored";
  files: Record<string, CheckpointFileEntry>;
};
type WorkspaceSnapshotEntry = {
  readonly hash: string;
  readonly bytes: Buffer | null;
  readonly restorable: boolean;
  readonly kind: SnapshotKind;
};

export async function captureWorkspaceMutation<T>(input: {
  readonly sessionsDirectory: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceRoot: string;
  readonly path: string;
  readonly displayPath?: string;
  readonly outsideWorkspace?: boolean;
  readonly mutate: () => Promise<T>;
}): Promise<T> {
  return captureWorkspaceMutations({
    sessionsDirectory: input.sessionsDirectory,
    sessionId: input.sessionId,
    runId: input.runId,
    workspaceRoot: input.workspaceRoot,
    paths: [input.path],
    ...(input.displayPath ? { displayPaths: { [input.path]: input.displayPath } } : {}),
    ...(input.outsideWorkspace ? { outsideWorkspace: true } : {}),
    mutate: input.mutate,
  });
}

export async function captureWorkspaceMutations<T>(input: {
  readonly sessionsDirectory: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceRoot: string;
  readonly paths: readonly string[];
  readonly displayPaths?: Readonly<Record<string, string>>;
  readonly outsideWorkspace?: boolean;
  readonly mutate: () => Promise<T>;
}): Promise<T> {
  if (input.outsideWorkspace) {
    return input.mutate();
  }
  const root = await realpath(resolve(input.workspaceRoot));
  const targets = await Promise.all(input.paths.map(async (path) => ({
    path,
    target: await resolveWorkspaceTarget(root, path),
  })));
  const uniqueTargets = [...new Map(
    targets.map(({ path, target }) => {
      const relPath = relative(root, target).split(sep).join("/");
      const entryKey = input.displayPaths?.[path] ?? relPath;
      return [entryKey, { path, relPath, entryKey, target }];
    }),
  ).values()];
  const recordPath = checkpointPath(input.sessionsDirectory, input.sessionId, input.runId);

  return withWriteLock(recordPath, async () => {
    const now = new Date().toISOString();
    const existing = await readRecord(recordPath);
    const record: CheckpointRecord = existing ?? {
      id: input.runId,
      runId: input.runId,
      workspaceRoot: root,
      createdAt: now,
      updatedAt: now,
      status: "pending",
      files: {},
    };
    const isCrossFolderEntry = record.workspaceRoot !== root;
    if (isCrossFolderEntry && !input.displayPaths) {
      throw new Error("A checkpoint cannot span multiple workspace roots.");
    }

    const pendingFiles = { ...record.files };
    for (const { relPath, entryKey, target } of uniqueTargets) {
      const previous = record.files[entryKey];
      const before = previous
        ? previous.before
        : await saveSnapshot(input.sessionsDirectory, input.sessionId, target);
      pendingFiles[entryKey] = {
        before,
        after: previous ? previous.after : "skipped",
        ...(isCrossFolderEntry || entryKey !== relPath ? { workspaceRoot: root, relativePath: relPath } : {}),
      };
    }
    const pending: CheckpointRecord = {
      ...record,
      updatedAt: now,
      status: "pending",
      files: pendingFiles,
    };
    await writeRecord(recordPath, pending);

    let result: T;
    let mutationError: unknown;
    let mutationFailed = false;
    try {
      result = await input.mutate();
    } catch (error) {
      mutationFailed = true;
      mutationError = error;
    }

    const completeFiles = { ...pending.files };
    for (const { entryKey, target } of uniqueTargets) {
      completeFiles[entryKey] = {
        ...completeFiles[entryKey]!,
        after: await saveSnapshot(input.sessionsDirectory, input.sessionId, target),
      };
    }
    const complete: CheckpointRecord = {
      ...pending,
      updatedAt: new Date().toISOString(),
      status: "complete",
      files: completeFiles,
    };
    await writeRecord(recordPath, complete);
    if (mutationFailed) throw mutationError;
    return result!;
  });
}

export async function captureWorkspaceProcess<T>(input: {
  readonly sessionsDirectory: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceRoot: string;
  readonly folderScopes?: ReadonlyArray<{ readonly root: string; readonly alias: string }>;
  readonly mutate: () => Promise<T>;
  readonly onFilesChanged?: (changes: readonly ToolFileChange[]) => void;
}): Promise<T> {
  const scopes = input.folderScopes?.length
    ? await Promise.all(input.folderScopes.map(async (scope) => ({
        root: await realpath(resolve(scope.root)),
        alias: scope.alias,
      })))
    : [{ root: await realpath(resolve(input.workspaceRoot)), alias: "" }];
  const usePrefix = scopes.length > 1;
  const before = new Map<string, { root: string; relativePath: string; displayPath: string; entry: WorkspaceSnapshotEntry }>();
  let snapshotSkipped = false;
  try {
    for (const scope of scopes) {
      const snap = await readWorkspaceSnapshot(scope.root);
      for (const [relPath, entry] of snap) {
        const displayPath = usePrefix ? `${scope.alias}/${relPath}` : relPath;
        before.set(`${scope.root}\0${relPath}`, { root: scope.root, relativePath: relPath, displayPath, entry });
      }
    }
  } catch (error) {
    if (error instanceof ProcessSnapshotLimitError) {
      snapshotSkipped = true;
    } else {
      throw error;
    }
  }
  let result: T;
  let mutationError: unknown;
  let mutationFailed = false;
  try {
    result = await input.mutate();
  } catch (error) {
    mutationFailed = true;
    mutationError = error;
  }

  if (snapshotSkipped) {
    if (mutationFailed) throw mutationError;
    return result!;
  }

  const after = new Map<string, { root: string; relativePath: string; displayPath: string; entry: WorkspaceSnapshotEntry }>();
  try {
    for (const scope of scopes) {
      const snap = await readWorkspaceSnapshot(scope.root);
      for (const [relPath, entry] of snap) {
        const displayPath = usePrefix ? `${scope.alias}/${relPath}` : relPath;
        after.set(`${scope.root}\0${relPath}`, { root: scope.root, relativePath: relPath, displayPath, entry });
      }
    }
  } catch (error) {
    if (error instanceof ProcessSnapshotLimitError) {
      if (mutationFailed) throw mutationError;
      return result!;
    }
    throw error;
  }
  const changedKeys = [...new Set([...before.keys(), ...after.keys()])]
    .filter((key) => before.get(key)?.entry.hash !== after.get(key)?.entry.hash)
    .sort();
  const fileChanges = changedKeys.map((key): ToolFileChange => {
    const beforeItem = before.get(key);
    const afterItem = after.get(key);
    const item = (afterItem ?? beforeItem)!;
    const beforeText = snapshotEntryText(beforeItem?.entry);
    const afterText = snapshotEntryText(afterItem?.entry);
    const stats = beforeText === undefined || afterText === undefined
      ? undefined
      : countTextChangeStats(beforeText, afterText);
    return {
      path: item.displayPath,
      operation: beforeItem === undefined
        ? "write_file"
        : afterItem === undefined
          ? "delete_file"
          : "edit_file",
      ...(stats === undefined ? {} : stats),
    };
  });
  if (changedKeys.length) {
    const recordPath = checkpointPath(input.sessionsDirectory, input.sessionId, input.runId);
    const defaultRoot = scopes[0]!.root;
    await withWriteLock(recordPath, async () => {
      const now = new Date().toISOString();
      const existing = await readRecord(recordPath);
      const record: CheckpointRecord = existing ?? {
        id: input.runId,
        runId: input.runId,
        workspaceRoot: defaultRoot,
        createdAt: now,
        updatedAt: now,
        status: "pending",
        files: {},
      };
      const files = { ...record.files };
      for (const key of changedKeys) {
        const item = (after.get(key) ?? before.get(key))!;
        const previous = files[item.displayPath];
        const beforeEntry = before.get(key)?.entry;
        const afterEntry = after.get(key)?.entry;
        const beforeRef = previous?.before ?? await saveSnapshotEntry(
          input.sessionsDirectory,
          input.sessionId,
          beforeEntry,
        );
        const afterRef = await saveSnapshotEntry(
          input.sessionsDirectory,
          input.sessionId,
          afterEntry,
        );
        files[item.displayPath] = {
          before: beforeRef,
          after: afterRef,
          ...(item.root !== record.workspaceRoot || item.displayPath !== item.relativePath
            ? { workspaceRoot: item.root, relativePath: item.relativePath }
            : {}),
        };
      }
      await writeRecord(recordPath, {
        ...record,
        updatedAt: new Date().toISOString(),
        status: "complete",
        files,
      });
    });
  }

  input.onFilesChanged?.(fileChanges);

  if (mutationFailed) throw mutationError;
  return result!;
}

function snapshotEntryText(entry: WorkspaceSnapshotEntry | undefined): string | null | undefined {
  if (!entry) return null;
  if (!entry.bytes) return undefined;
  return decodeSnapshotText(entry.bytes);
}

export async function listWorkspaceCheckpoints(
  sessionsDirectory: string,
  sessionId: string,
): Promise<WorkspaceCheckpoint[]> {
  const directory = sessionCheckpointDirectory(sessionsDirectory, sessionId);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }

  const records = await Promise.all(names
    .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
    .map(async (name) => readRecord(resolve(directory, name))));
  const checkpoints = await Promise.all(records
    .filter((record): record is CheckpointRecord => record !== undefined)
    .map((record) => toPublicCheckpoint(record, sessionsDirectory, sessionId)));
  return checkpoints.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

const MAX_DIFF_VIEW_BYTES = 512 * 1024;

export interface WorkspaceCheckpointFileDiff {
  readonly path: string;
  readonly before: string;
  readonly after: string;
  readonly skippedReason?: "binary_or_large";
}

/** Read the before/after text content of a single file in a checkpoint for on-demand diff viewing. */
export async function readWorkspaceCheckpointFileDiff(input: {
  readonly sessionsDirectory: string;
  readonly sessionId: string;
  readonly checkpointId: string;
  readonly path: string;
}): Promise<WorkspaceCheckpointFileDiff | undefined> {
  const record = await readRecord(
    checkpointPath(input.sessionsDirectory, input.sessionId, input.checkpointId),
  );
  if (!record) return undefined;
  const change = record.files[input.path];
  if (!change) return undefined;

  if (change.before === "skipped" || change.after === "skipped") {
    return { path: input.path, before: "", after: "", skippedReason: "binary_or_large" };
  }
  const [beforeBytes, afterBytes] = await Promise.all([
    change.before === null ? Promise.resolve(Buffer.alloc(0)) : readBlob(input.sessionsDirectory, input.sessionId, change.before),
    change.after === null ? Promise.resolve(Buffer.alloc(0)) : readBlob(input.sessionsDirectory, input.sessionId, change.after),
  ]);
  if ((change.before !== null && !beforeBytes) || (change.after !== null && !afterBytes)) {
    return { path: input.path, before: "", after: "", skippedReason: "binary_or_large" };
  }
  if ((beforeBytes?.byteLength ?? 0) > MAX_DIFF_VIEW_BYTES || (afterBytes?.byteLength ?? 0) > MAX_DIFF_VIEW_BYTES) {
    return { path: input.path, before: "", after: "", skippedReason: "binary_or_large" };
  }
  const beforeText = beforeBytes ? decodeSnapshotText(beforeBytes) : "";
  const afterText = afterBytes ? decodeSnapshotText(afterBytes) : "";
  if (beforeText === undefined || afterText === undefined) {
    return { path: input.path, before: "", after: "", skippedReason: "binary_or_large" };
  }
  return {
    path: input.path,
    before: beforeText,
    after: afterText,
  };
}

export async function deleteWorkspaceCheckpoints(
  sessionsDirectory: string,
  sessionId: string,
): Promise<void> {
  const directory = sessionCheckpointDirectory(sessionsDirectory, sessionId);
  await rm(directory, {
    recursive: true,
    force: true,
  });
  await rmdir(dirname(directory)).catch(() => undefined);
}

export async function restoreWorkspaceCheckpoint(input: {
  readonly sessionsDirectory: string;
  readonly sessionId: string;
  readonly checkpointId: string;
  readonly workspaceRoot: string;
  readonly allowedWorkspaceRoots?: readonly string[];
}): Promise<WorkspaceCheckpoint> {
  const root = await realpath(resolve(input.workspaceRoot));
  const allowedRoots = new Set(
    await Promise.all(
      [input.workspaceRoot, ...(input.allowedWorkspaceRoots ?? [])].map((candidate) =>
        realpath(resolve(candidate)).catch(() => resolve(candidate)),
      ),
    ),
  );
  const recordPath = checkpointPath(
    input.sessionsDirectory,
    input.sessionId,
    input.checkpointId,
  );
  return withWriteLock(recordPath, async () => {
    const record = await readRecord(recordPath);
    if (!record) throw new Error("The requested checkpoint does not exist.");
    if (record.status !== "complete" && record.status !== "restoring") {
      throw new Error(`The checkpoint is ${record.status} and cannot be restored.`);
    }
    if (!allowedRoots.has(record.workspaceRoot)) {
      throw new Error("The checkpoint belongs to a different workspace.");
    }

    const resuming = record.status === "restoring";
    const targets = await Promise.all(Object.entries(record.files).map(async ([path, change]) => {
      if (change.before === "skipped" || change.after === "skipped") {
        throw new Error(`Checkpoint file '${path}' exceeds the snapshot limit.`);
      }
      const entryRoot = change.workspaceRoot
        ? await realpath(resolve(change.workspaceRoot)).catch(() => resolve(change.workspaceRoot!))
        : record.workspaceRoot;
      if (!allowedRoots.has(entryRoot)) {
        throw new Error(`Checkpoint file '${path}' belongs to a different workspace.`);
      }
      const target = await resolveWorkspaceTarget(entryRoot, change.relativePath ?? path);
      const current = await snapshotRef(input.sessionsDirectory, input.sessionId, target);
      const alreadyRestored = snapshotsEqual(current, change.before);
      if (!snapshotsEqual(current, change.after) && !(resuming && alreadyRestored)) {
        throw new Error(`Checkpoint restore conflict at '${path}': the file changed after this checkpoint.`);
      }
      const beforeBytes = change.before === null
        ? null
        : await readBlob(input.sessionsDirectory, input.sessionId, change.before);
      if (change.before !== null && !beforeBytes) {
        throw new Error(`Checkpoint data for '${path}' is missing.`);
      }
      return {
        path,
        target,
        beforeBytes,
        beforeKind: snapshotKind(change.before),
        alreadyRestored,
      };
    }));

    if (!resuming) {
      await writeRecord(recordPath, {
        ...record,
        status: "restoring",
        updatedAt: new Date().toISOString(),
      });
    }

    for (const item of targets) {
      if (item.alreadyRestored) continue;
      if (item.beforeBytes === null) {
        await unlink(item.target).catch((error: unknown) => {
          if (!isMissing(error)) throw error;
        });
      } else if (item.beforeKind !== "file") {
        await unlink(item.target).catch((error: unknown) => {
          if (!isMissing(error)) throw error;
        });
        await mkdir(dirname(item.target), { recursive: true });
        await symlink(
          item.beforeBytes.toString("utf8"),
          item.target,
          item.beforeKind === "symlink-directory" ? "dir" : "file",
        );
      } else {
        await atomicWrite(item.target, item.beforeBytes);
      }
    }
    const restored: CheckpointRecord = {
      ...record,
      status: "restored",
      updatedAt: new Date().toISOString(),
    };
    await writeRecord(recordPath, restored);
    return toPublicCheckpoint(restored, input.sessionsDirectory, input.sessionId);
  });
}

async function toPublicCheckpoint(
  record: CheckpointRecord,
  sessionsDirectory: string,
  sessionId: string,
): Promise<WorkspaceCheckpoint> {
  return {
    id: record.id,
    runId: record.runId,
    workspaceRoot: record.workspaceRoot,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    status: record.status,
    files: await Promise.all(Object.entries(record.files).map(async ([path, change]) => ({
      path,
      ...(change.workspaceRoot ? { workspaceRoot: change.workspaceRoot } : {}),
      before: change.before,
      after: change.after,
      restorable: change.before !== "skipped" && change.after !== "skipped",
      ...await checkpointFileChangeStats(
        sessionsDirectory,
        sessionId,
        change.before,
        change.after,
      ),
    }))),
  };
}

const MAX_CHANGE_DIFF_CELLS = 1_000_000;

async function checkpointFileChangeStats(
  sessionsDirectory: string,
  sessionId: string,
  before: SnapshotRef,
  after: SnapshotRef,
): Promise<{ readonly changed?: boolean; readonly added?: number; readonly removed?: number }> {
  if (before === "skipped" || after === "skipped") return {};
  if (snapshotsEqual(before, after)) return { changed: false, added: 0, removed: 0 };
  if ((before !== null && snapshotKind(before) !== "file")
    || (after !== null && snapshotKind(after) !== "file")) {
    return { changed: true };
  }

  const beforeBytes = before === null ? Buffer.alloc(0) : await readBlob(sessionsDirectory, sessionId, before);
  const afterBytes = after === null ? Buffer.alloc(0) : await readBlob(sessionsDirectory, sessionId, after);
  if (!beforeBytes || !afterBytes) return { changed: true };
  const beforeText = decodeSnapshotText(beforeBytes);
  const afterText = decodeSnapshotText(afterBytes);
  if (beforeText === undefined || afterText === undefined) return { changed: true };

  const beforeLines = splitSnapshotLines(beforeText);
  const afterLines = splitSnapshotLines(afterText);
  if (beforeLines.length * afterLines.length > MAX_CHANGE_DIFF_CELLS) return { changed: true };

  const lcs = new Uint32Array(afterLines.length + 1);
  for (const beforeLine of beforeLines) {
    let diagonal = 0;
    for (let column = 1; column <= afterLines.length; column += 1) {
      const previous = lcs[column]!;
      lcs[column] = beforeLine === afterLines[column - 1]
        ? diagonal + 1
        : Math.max(previous, lcs[column - 1]!);
      diagonal = previous;
    }
  }

  const unchanged = lcs[afterLines.length]!;
  return {
    changed: true,
    added: afterLines.length - unchanged,
    removed: beforeLines.length - unchanged,
  };
}

function decodeSnapshotText(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function splitSnapshotLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

async function saveSnapshot(
  sessionsDirectory: string,
  sessionId: string,
  file: string,
): Promise<SnapshotRef> {
  let bytes: Buffer;
  let kind: SnapshotKind = "file";
  try {
    const metadata = await lstat(file);
    if (metadata.isSymbolicLink()) {
      const target = await readlink(file);
      const targetInfo = await stat(file).catch(() => undefined);
      kind = targetInfo?.isDirectory() ? "symlink-directory" : "symlink-file";
      bytes = Buffer.from(target, "utf8");
    } else {
      if (!metadata.isFile()) return "skipped";
      if (metadata.size > MAX_SNAPSHOT_BYTES) return "skipped";
      bytes = await readFile(file);
    }
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  return saveSnapshotBytes(sessionsDirectory, sessionId, bytes, kind);
}

async function saveSnapshotBytes(
  sessionsDirectory: string,
  sessionId: string,
  bytes: Buffer,
  kind: SnapshotKind = "file",
): Promise<string> {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const blob = checkpointBlobPath(sessionsDirectory, sessionId, hash);
  await mkdir(dirname(blob), { recursive: true });
  try {
    await writeFile(blob, bytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
  }
  return `${snapshotPrefix(kind)}${hash}`;
}

async function saveSnapshotEntry(
  sessionsDirectory: string,
  sessionId: string,
  entry: WorkspaceSnapshotEntry | undefined,
): Promise<SnapshotRef> {
  if (!entry) return null;
  if (!entry.restorable || !entry.bytes) return "skipped";
  return saveSnapshotBytes(sessionsDirectory, sessionId, entry.bytes, entry.kind);
}

async function readWorkspaceSnapshot(root: string): Promise<Map<string, WorkspaceSnapshotEntry>> {
  const fileCandidates: Array<{ readonly target: string; readonly symbolicLink: boolean }> = [];

  async function collectFiles(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    const subdirectories: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!IGNORED_PROCESS_DIRECTORIES.has(entry.name)) {
          subdirectories.push(resolve(directory, entry.name));
        }
        continue;
      }
      const symbolicLink = entry.isSymbolicLink();
      if (!entry.isFile() && !symbolicLink) continue;
      if (fileCandidates.length >= MAX_PROCESS_SNAPSHOT_FILES) {
        throw new ProcessSnapshotLimitError("Workspace is too large to checkpoint safely before exec.");
      }
      fileCandidates.push({
        target: resolve(directory, entry.name),
        symbolicLink,
      });
    }
    if (subdirectories.length > 0) {
      await Promise.all(subdirectories.map((subdir) => collectFiles(subdir)));
    }
  }

  await collectFiles(root);

  const snapshots = new Map<string, WorkspaceSnapshotEntry>();
  const allowMetadataCache = fileCandidates.length >= STAT_CACHE_MIN_FILES;
  let totalBytes = 0;
  let cursor = 0;

  async function processWorker(): Promise<void> {
    while (cursor < fileCandidates.length) {
      const candidate = fileCandidates[cursor++]!;
      const { target, symbolicLink } = candidate;
      const linkTarget = symbolicLink ? await readlink(target) : undefined;
      const metadata = symbolicLink ? undefined : await stat(target);
      const entrySize = symbolicLink
        ? Buffer.byteLength(linkTarget!, "utf8")
        : metadata!.size;
      totalBytes += entrySize;
      if (totalBytes > MAX_PROCESS_SNAPSHOT_BYTES) {
        throw new ProcessSnapshotLimitError("Workspace exceeds the 512 MiB exec checkpoint scan limit.");
      }

      const path = relative(root, target).split(sep).join("/");
      if (!symbolicLink && allowMetadataCache && metadata) {
        const cached = processFileSnapshotCache.get(target);
        if (
          cached
          && cached.size === metadata.size
          && cached.mtimeMs === metadata.mtimeMs
          && cached.ctimeMs === metadata.ctimeMs
        ) {
          snapshots.set(path, cached.entry);
          continue;
        }
      }

      const bytes = symbolicLink
        ? Buffer.from(linkTarget!, "utf8")
        : entrySize <= MAX_SNAPSHOT_BYTES ? await readFile(target) : null;
      const restorable = symbolicLink || entrySize <= MAX_SNAPSHOT_BYTES;
      const kind: SnapshotKind = symbolicLink
        ? (await stat(target).catch(() => undefined))?.isDirectory()
          ? "symlink-directory"
          : "symlink-file"
        : "file";
      const hash = bytes
        ? createHash("sha256").update(bytes).digest("hex")
        : await hashFile(target);
      const snapshotEntry: WorkspaceSnapshotEntry = {
        hash: `${snapshotPrefix(kind)}${hash}`,
        bytes,
        restorable,
        kind,
      };
      if (!symbolicLink && allowMetadataCache && metadata) {
        cacheProcessFileSnapshot(target, metadata.size, metadata.mtimeMs, metadata.ctimeMs, snapshotEntry);
      }
      snapshots.set(path, snapshotEntry);
    }
  }

  const workerCount = Math.min(PROCESS_SNAPSHOT_CONCURRENCY, Math.max(1, fileCandidates.length));
  await Promise.all(Array.from({ length: workerCount }, () => processWorker()));
  return snapshots;
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function snapshotRef(
  sessionsDirectory: string,
  sessionId: string,
  file: string,
): Promise<SnapshotRef> {
  return saveSnapshot(sessionsDirectory, sessionId, file);
}

async function readBlob(
  sessionsDirectory: string,
  sessionId: string,
  snapshot: string,
): Promise<Buffer | null> {
  const hash = snapshotHash(snapshot);
  if (!/^[a-f0-9]{64}$/.test(hash)) return null;
  try {
    return await readFile(checkpointBlobPath(sessionsDirectory, sessionId, hash));
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function resolveWorkspaceTarget(root: string, path: string): Promise<string> {
  if (!path.trim() || isAbsolute(path)) throw new Error("Checkpoint paths must be workspace-relative.");
  const candidate = resolve(root, path);
  const relativePath = relative(root, candidate);
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error("Checkpoint path escapes the workspace.");
  }

  let parent = dirname(candidate);
  while (true) {
    try {
      const actualParent = await realpath(parent);
      if (!isWithin(root, actualParent)) throw new Error("Checkpoint path resolves outside the workspace.");
      const target = resolve(actualParent, relative(parent, candidate));
      const metadata = await lstat(candidate).catch((error: unknown) => {
        if (isMissing(error)) return undefined;
        throw error;
      });
      if (!metadata || metadata.isSymbolicLink()) return target;
      const actualTarget = await realpath(candidate);
      if (!isWithin(root, actualTarget)) {
        throw new Error("Checkpoint path resolves outside the workspace.");
      }
      return actualTarget;
    } catch (error) {
      if (!isMissing(error)) throw error;
      const next = dirname(parent);
      if (next === parent) throw error;
      parent = next;
    }
  }
}

function snapshotPrefix(kind: SnapshotKind): string {
  if (kind === "symlink-directory") return "sd:";
  if (kind === "symlink-file") return "sf:";
  return "f:";
}

function snapshotKind(snapshot: SnapshotRef): SnapshotKind {
  if (typeof snapshot !== "string") return "file";
  if (snapshot.startsWith("sd:")) return "symlink-directory";
  if (snapshot.startsWith("sf:")) return "symlink-file";
  return "file";
}

function snapshotHash(snapshot: string): string {
  if (/^(?:f|sf|sd):/.test(snapshot)) return snapshot.slice(snapshot.indexOf(":") + 1);
  return snapshot;
}

function snapshotsEqual(left: SnapshotRef, right: SnapshotRef): boolean {
  if (left === right) return true;
  if (left === null || right === null || left === "skipped" || right === "skipped") return false;
  return snapshotHash(left) === snapshotHash(right)
    && snapshotKind(left) === snapshotKind(right);
}

async function writeRecord(file: string, record: CheckpointRecord): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await atomicWrite(file, Buffer.from(JSON.stringify(record), "utf8"));
}

async function readRecord(file: string): Promise<CheckpointRecord | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.files)) return undefined;
    return value as unknown as CheckpointRecord;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function atomicWrite(file: string, bytes: Buffer): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

function checkpointPath(sessionsDirectory: string, sessionId: string, runId: string): string {
  if (!runId.trim()) throw new Error("Checkpoint run id is required.");
  const id = createHash("sha256").update(runId).digest("hex");
  return resolve(sessionCheckpointDirectory(sessionsDirectory, sessionId), `${id}.json`);
}

function sessionCheckpointDirectory(sessionsDirectory: string, sessionId: string): string {
  const id = createHash("sha256").update(sessionId).digest("hex");
  return resolve(sessionsDirectory, "checkpoints", id);
}

function checkpointBlobPath(sessionsDirectory: string, sessionId: string, hash: string): string {
  return resolve(sessionCheckpointDirectory(sessionsDirectory, sessionId), "blobs", hash.slice(0, 2), hash);
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function withWriteLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = writes.get(key) ?? Promise.resolve();
  let release = (): void => {};
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  const tail = previous.then(() => gate);
  writes.set(key, tail);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (writes.get(key) === tail) writes.delete(key);
  }
}
