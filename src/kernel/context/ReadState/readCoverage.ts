import type { ConversationMessage } from "@vibeharness/sdk";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { matchesReadVersion, recordedReadVersion } from "./readState.js";
import {
  findWorkspaceFolder,
  type WorkspaceFolderEntry,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_FILES_PER_SESSION = 64;
const MAX_RANGES_PER_FILE = 8;
const MAX_CALLS_PER_RANGE = 32;
const MIN_TRIM_COVERAGE = 0.5;
const DEFAULT_READ_LINES = 400;
const SNAPSHOT_VERSION = 1;

interface ReadRange {
  readonly start: number;
  readonly end: number;
  readonly callIds: readonly string[];
}

interface FileCoverage {
  readonly path: string;
  readonly version: string;
  readonly totalLines: number;
  readonly ranges: readonly ReadRange[];
}

export interface ReadOutputRange {
  readonly start: number;
  readonly end: number;
  readonly totalLines: number;
}

const coverageBySession = new Map<string, Map<string, FileCoverage>>();
const loadedSessions = new Set<string>();

function sessionKey(sessionId: string, storageDirectory?: string): string {
  return storageDirectory
    ? `${resolve(storageDirectory)}\u0000${sessionId}`
    : sessionId;
}

function coverageSnapshotPath(storageDirectory: string, sessionId: string): string {
  const key = createHash("sha256").update(sessionId).digest("hex");
  return join(resolve(storageDirectory), `${key}.coverage.json`);
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function resolveInsideRoot(rootPath: string, candidatePath: string): Promise<string | undefined> {
  try {
    const root = await realpath(resolve(rootPath));
    const candidate = isAbsolute(candidatePath) ? resolve(candidatePath) : resolve(root, candidatePath);
    if (!within(root, candidate)) return undefined;
    const target = await realpath(candidate);
    return within(root, target) ? target : undefined;
  } catch {
    return undefined;
  }
}

async function resolveWorkspaceFile(
  workspaceRoot: string,
  inputPath: string,
  workspaceFolders?: readonly WorkspaceFolderEntry[],
  folderKey?: string,
): Promise<string | undefined> {
  const trimmed = inputPath.trim();
  if (!trimmed) return undefined;
  if (workspaceFolders && workspaceFolders.length > 0) {
    if (folderKey?.trim()) {
      const explicit = findWorkspaceFolder(workspaceFolders, folderKey);
      return explicit ? resolveInsideRoot(explicit.path, trimmed) : undefined;
    }
    if (isAbsolute(trimmed)) {
      for (const folder of workspaceFolders) {
        const hit = await resolveInsideRoot(folder.path, trimmed);
        if (hit) return hit;
      }
      return undefined;
    }
    const normalized = trimmed.replace(/\\/g, "/");
    if (workspaceFolders.length > 1) {
      for (const folder of workspaceFolders) {
        const prefix = `${folder.alias}/`;
        if (normalized.startsWith(prefix)) {
          return resolveInsideRoot(folder.path, normalized.slice(prefix.length));
        }
      }
      const matches: string[] = [];
      for (const folder of workspaceFolders) {
        const hit = await resolveInsideRoot(folder.path, trimmed);
        if (hit) matches.push(hit);
      }
      return matches.length === 1 ? matches[0] : undefined;
    }
    return resolveInsideRoot(workspaceFolders[0]!.path, trimmed);
  }
  if (isAbsolute(trimmed)) return undefined;
  return resolveInsideRoot(workspaceRoot, trimmed);
}

function visibleToolCallIds(messages: readonly ConversationMessage[]): Set<string> {
  const visible = new Set<string>();
  for (const message of messages) {
    if (message.role !== "tool" || !message.content) continue;
    if (message.content.includes("output elided:")
      || message.content.startsWith("[summarized]")) continue;
    if (message.toolCallId) visible.add(message.toolCallId);
  }
  return visible;
}

function mergeRanges(ranges: readonly ReadRange[]): ReadRange[] {
  const sorted = [...ranges].sort((left, right) => left.start - right.start);
  const merged: Array<{ start: number; end: number; callIds: string[] }> = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range.start <= last.end + 1) {
      last.end = Math.max(last.end, range.end);
      for (const callId of range.callIds) {
        if (!last.callIds.includes(callId) && last.callIds.length < MAX_CALLS_PER_RANGE) {
          last.callIds.push(callId);
        }
      }
    } else {
      merged.push({ start: range.start, end: range.end, callIds: [...range.callIds] });
    }
  }
  return merged;
}

function parseReadRange(content: string): ReadOutputRange | undefined {
  if (content.includes("[line truncated]")) return undefined;
  const numbers = content
    .split("\n")
    .flatMap((line) => {
      const match = /^(\d+): /.exec(line);
      return match ? [Number(match[1])] : [];
    });
  if (!numbers.length) return undefined;

  const total = /\[(?:\d+ more lines of (\d+)|end of file; (\d+) lines? total|file has (\d+) lines?);?/.exec(content);
  const totalLines = total?.slice(1).find((value) => value !== undefined);
  if (totalLines === undefined) return undefined;
  const parsedTotal = Number(totalLines);
  if (!Number.isSafeInteger(parsedTotal) || parsedTotal < numbers.at(-1)!) return undefined;
  return {
    start: numbers[0]!,
    end: numbers.at(-1)!,
    totalLines: parsedTotal,
  };
}

function visibleRanges(
  ranges: readonly ReadRange[],
  visibleIds: ReadonlySet<string>,
): ReadRange[] {
  return ranges.filter((range) =>
    range.callIds.length > 0 && range.callIds.every((callId) => visibleIds.has(callId)));
}

function sessionCoverage(sessionId: string): Map<string, FileCoverage> {
  const existing = coverageBySession.get(sessionId);
  if (existing) {
    coverageBySession.delete(sessionId);
    coverageBySession.set(sessionId, existing);
    return existing;
  }
  const created = new Map<string, FileCoverage>();
  coverageBySession.set(sessionId, created);
  while (coverageBySession.size > 128) {
    const oldest = coverageBySession.keys().next().value;
    if (oldest === undefined) break;
    coverageBySession.delete(oldest);
  }
  return created;
}

async function loadCoverageSnapshot(
  key: string,
  sessionId: string,
  workspaceRoot: string,
  storageDirectory?: string,
  workspaceFolders?: readonly WorkspaceFolderEntry[],
): Promise<void> {
  if (loadedSessions.has(key)) return;
  loadedSessions.delete(key);
  loadedSessions.add(key);
  while (loadedSessions.size > 128) {
    const oldest = loadedSessions.values().next().value;
    if (oldest === undefined) break;
    loadedSessions.delete(oldest);
  }
  if (!storageDirectory) return;

  let snapshot: unknown;
  try {
    snapshot = JSON.parse(await readFile(
      coverageSnapshotPath(storageDirectory, sessionId),
      "utf8",
    ));
  } catch {
    return;
  }
  if (typeof snapshot !== "object" || snapshot === null) return;
  const record = snapshot as { version?: unknown; files?: unknown };
  if (record.version !== SNAPSHOT_VERSION || !Array.isArray(record.files)) return;

  const roots = (await Promise.all(
    [workspaceRoot, ...(workspaceFolders ?? []).map((item) => item.path)]
      .map((item) => realpath(resolve(item)).catch(() => undefined)),
  )).filter((item): item is string => Boolean(item));
  if (!roots.length) return;
  const coverage = sessionCoverage(key);
  for (const value of record.files.slice(0, MAX_FILES_PER_SESSION)) {
    if (typeof value !== "object" || value === null) continue;
    const file = value as Partial<FileCoverage>;
    if (typeof file.path !== "string" || typeof file.version !== "string"
      || !Number.isSafeInteger(file.totalLines) || Number(file.totalLines) < 1
      || !Array.isArray(file.ranges)) continue;
    const target = await realpath(file.path).catch(() => undefined);
    if (!target || !roots.some((root) => within(root, target)) || target !== file.path) continue;
    if (!await matchesReadVersion(target, file.version)) continue;

    const ranges = file.ranges.slice(0, MAX_RANGES_PER_FILE).flatMap((range) => {
      if (typeof range !== "object" || range === null) return [];
      const item = range as Partial<ReadRange>;
      if (!Number.isSafeInteger(item.start) || !Number.isSafeInteger(item.end)
        || item.start! < 1 || item.end! < item.start!
        || item.end! > Number(file.totalLines)
        || !Array.isArray(item.callIds)) return [];
      const callIds = item.callIds
        .filter((callId): callId is string => typeof callId === "string")
        .slice(0, MAX_CALLS_PER_RANGE);
      if (!callIds.length) return [];
      return [{ start: item.start!, end: item.end!, callIds }];
    });
    if (!ranges.length) continue;
    coverage.set(target, {
      path: target,
      version: file.version,
      totalLines: Math.max(1, file.totalLines as number),
      ranges,
    });
  }
}

async function persistCoverageSnapshot(
  sessionId: string,
  coverage: ReadonlyMap<string, FileCoverage>,
  storageDirectory?: string,
): Promise<void> {
  if (!storageDirectory) return;
  const target = coverageSnapshotPath(storageDirectory, sessionId);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await mkdir(resolve(storageDirectory), { recursive: true });
    await writeFile(temporary, JSON.stringify({
      version: SNAPSHOT_VERSION,
      files: [...coverage.values()],
    }), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, target);
  } catch {
    // A cache write must not turn a successful workspace read into a failed tool call.
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function applyReadCoverage(
  options: {
    readonly sessionId: string;
    readonly workspaceRoot: string;
    readonly workspaceFolders?: readonly WorkspaceFolderEntry[];
    readonly storageDirectory?: string;
    readonly messages: readonly ConversationMessage[];
    readonly input: unknown;
    readonly callId: string;
    readonly content: string;
  },
): Promise<string> {
  const args = typeof options.input === "object" && options.input !== null
    ? options.input as Record<string, unknown>
    : {};
  if (typeof args.path !== "string" || args.pages !== undefined) return options.content;
  const folder = typeof args.folder === "string" && args.folder.trim() ? args.folder : undefined;
  const file = await resolveWorkspaceFile(
    options.workspaceRoot,
    args.path,
    options.workspaceFolders,
    folder,
  );
  if (!file) return options.content;

  const key = sessionKey(options.sessionId, options.storageDirectory);
  await loadCoverageSnapshot(
    key,
    options.sessionId,
    options.workspaceRoot,
    options.storageDirectory,
    options.workspaceFolders,
  );
  const coverage = sessionCoverage(key);
  const previous = coverage.get(file);
  let content = options.content;
  const currentVersion = recordedReadVersion(file);
  const versionIsCurrent = previous
    ? currentVersion === undefined
      ? await matchesReadVersion(file, previous.version)
      : currentVersion === previous.version
    : false;
  if (previous && !versionIsCurrent) {
    coverage.delete(file);
  } else if (previous) {
    const visible = visibleToolCallIds(options.messages);
    const ranges = visibleRanges(previous.ranges, visible);
    const offset = Math.max(1, Number(args.offset ?? 1) || 1);
    const limit = Math.max(1, Number(args.limit ?? DEFAULT_READ_LINES) || DEFAULT_READ_LINES);
    const requestedEnd = Math.min(
      offset + limit - 1,
      Math.max(previous.totalLines, offset),
    );
    const complete = ranges.find((range) =>
      range.start <= offset && range.end >= requestedEnd);
    if (complete) {
      return `Unchanged since your earlier read of ${args.path} `
        + `(lines ${offset}-${requestedEnd}). Refer to that result instead; `
        + "use a different offset or limit if you need another part.";
    }

    const prefix = ranges.find((range) =>
      range.start <= offset && range.end > offset);
    if (prefix) {
      const coveredEnd = Math.min(prefix.end, requestedEnd - 1);
      const coveredLines = coveredEnd - offset + 1;
      const requestedLines = requestedEnd - offset + 1;
      if (coveredLines > 0 && coveredLines / requestedLines >= MIN_TRIM_COVERAGE) {
        const retained = content.split("\n").filter((line) => {
          const match = /^(\d+): /.exec(line);
          if (!match) return true;
          const lineNumber = Number(match[1]);
          return lineNumber < offset || lineNumber > coveredEnd;
        });
        if (retained.length < content.split("\n").length) {
          content = `[Lines ${offset}-${coveredEnd} unchanged since your earlier read — omitted here.]\n`
            + retained.join("\n");
        }
      }
    }
  }

  const currentRange = parseReadRange(content);
  const version = recordedReadVersion(file);
  if (currentRange && version) {
    const ranges = previous?.version === version ? previous.ranges : [];
    const merged = mergeRanges([
      ...ranges,
      { ...currentRange, callIds: [options.callId] },
    ]).slice(-MAX_RANGES_PER_FILE);
    coverage.delete(file);
    coverage.set(file, {
      path: file,
      version,
      totalLines: currentRange.totalLines,
      ranges: merged,
    });
    while (coverage.size > MAX_FILES_PER_SESSION) {
      const oldest = coverage.keys().next().value;
      if (oldest === undefined) break;
      coverage.delete(oldest);
    }
  }
  await persistCoverageSnapshot(
    options.sessionId,
    coverage,
    options.storageDirectory,
  );
  return content;
}

export function clearReadCoverageMemory(sessionId: string, storageDirectory?: string): void {
  const key = sessionKey(sessionId, storageDirectory);
  coverageBySession.delete(key);
  loadedSessions.delete(key);
}

export async function clearReadCoverage(
  sessionId: string,
  storageDirectory?: string,
): Promise<void> {
  clearReadCoverageMemory(sessionId, storageDirectory);
  if (storageDirectory) {
    await unlink(coverageSnapshotPath(storageDirectory, sessionId)).catch(() => undefined);
  }
}
