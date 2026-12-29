import {
  createServiceToken,
  definePlugin,
  SessionStoreToken,
  type ConversationMessage,
  type Session,
  type SessionPlan,
  type SessionPlanStep,
  type SessionStore,
  type ServiceToken,
} from "@vibeharness/sdk";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { deleteWorkspaceCheckpoints } from "../Checkpoints/checkpoints.js";
import { clearMemoryExtractionCursor } from "../Memory/memoryExtraction.js";
import { clearReadCoverage } from "../ReadState/readCoverage.js";
import { deleteTurnHistory } from "../Turns/turnJournal.js";
import {
  deleteCompactionSnapshot,
  projectCompactedMessages,
  readCompactionSnapshot,
  type CompactionSnapshot,
} from "../Window/compactionState.js";
import { estimateConversationTokens } from "../Window/tokenBudget.js";
import { deleteChildContext } from "../../subagents/Contexts/childContextStore.js";
import { AsyncKeyedWriteQueue } from "../Persistence/writeQueue.js";
import { sanitizeStoredSessionTitle } from "./titleGenerator.js";
import { isSessionModeContextNote } from "./sessionModeContext.js";
import {
  deleteIndexedSession,
  getIndexedSession,
  hasWorkspaceIndexDb,
  listIndexedSessionMtimes,
  listIndexedSessionSummaries,
  replaceIndexedSessionMetadata,
  upsertIndexedSession,
} from "../Persistence/sqliteIndex.js";

const configSchema = z.object({ directory: z.string().min(1).optional() });
type SessionConfig = z.infer<typeof configSchema>;

export const SessionDirectoryToken: ServiceToken<string> = createServiceToken(
  "vibeharness.agent.session-directory",
);

function defaultDirectory(): string {
  const dataRoot = process.env.XDG_DATA_HOME
    ?? process.env.LOCALAPPDATA
    ?? join(homedir(), ".local", "share");
  const explicitId = process.env.VIBEHARNESS_WORKSPACE_ID?.trim();
  const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd());
  const applicationRoot = process.env.VIBEHARNESS_PROJECT_ROOT
    ? resolve(process.env.VIBEHARNESS_PROJECT_ROOT)
    : undefined;
  const identity = process.platform === "win32" ? workspace.toLocaleLowerCase() : workspace;
  const legacyKey = createHash("sha256").update(identity).digest("hex").slice(0, 24);
  if (applicationRoot === workspace && (!explicitId || explicitId === legacyKey)) {
    return join(dataRoot, "VibeHarness", "sessions");
  }

  const workspaceKey = explicitId && /^[A-Za-z0-9_-]{6,128}$/.test(explicitId)
    ? explicitId
    : legacyKey;
  return join(dataRoot, "VibeHarness", "workspaces", workspaceKey, "sessions");
}

function fileKey(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

function sessionJsonlPath(directory: string, sessionId: string): string {
  return join(resolve(directory), `${fileKey(sessionId)}.jsonl`);
}

function sessionJsonPath(directory: string, sessionId: string): string {
  return join(resolve(directory), `${fileKey(sessionId)}.json`);
}

async function resolveSessionFiles(directory: string, files: readonly string[]): Promise<string[]> {
  const jsonlByKey = new Map<string, string>();
  const jsonByKey = new Map<string, string>();
  for (const file of files) {
    const jsonlMatch = /^([a-f0-9]{64})\.jsonl$/.exec(file);
    if (jsonlMatch) {
      jsonlByKey.set(jsonlMatch[1]!, file);
      continue;
    }
    const jsonMatch = /^([a-f0-9]{64})\.json$/.exec(file);
    if (jsonMatch) {
      jsonByKey.set(jsonMatch[1]!, file);
    }
  }
  const selected: string[] = [];
  for (const [key, jsonlFile] of jsonlByKey) {
    const jsonFile = jsonByKey.get(key);
    if (!jsonFile) {
      selected.push(jsonlFile);
      continue;
    }
    const [jsonlStat, jsonStat] = await Promise.all([
      open(join(directory, jsonlFile), "r").then(async (h) => {
        try { return (await h.stat()).mtimeMs; } finally { await h.close().catch(() => undefined); }
      }).catch(() => 0),
      open(join(directory, jsonFile), "r").then(async (h) => {
        try { return (await h.stat()).mtimeMs; } finally { await h.close().catch(() => undefined); }
      }).catch(() => 0),
    ]);
    selected.push(jsonStat > jsonlStat ? jsonFile : jsonlFile);
  }
  for (const [key, jsonFile] of jsonByKey) {
    if (!jsonlByKey.has(key)) selected.push(jsonFile);
  }
  return selected;
}

function serializeSessionJsonl(session: Session): string {
  const header = {
    type: "session",
    id: session.id,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
    ...(session.plan === undefined ? {} : { plan: session.plan }),
  };
  const lines = [JSON.stringify(header)];
  for (const message of session.messages) {
    lines.push(JSON.stringify({ type: "message", message }));
  }
  return `${lines.join("\n")}\n`;
}

function parseSessionJsonl(
  raw: string,
  sessionId: string | undefined,
  liveToolCallIds: ReadonlySet<string> = new Set(),
): Session {
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    throw new Error(`Session file for '${sessionId ?? "unknown"}' is malformed.`);
  }
  let headerRecord: Record<string, unknown>;
  try {
    const parsed = JSON.parse(lines[0]!) as unknown;
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("invalid header");
    }
    headerRecord = parsed as Record<string, unknown>;
  } catch {
    throw new Error(`Session file for '${sessionId ?? "unknown"}' is malformed.`);
  }
  const resolvedId = typeof headerRecord.id === "string" ? headerRecord.id : undefined;
  if (
    headerRecord.type !== "session"
    || !resolvedId
    || (sessionId !== undefined && resolvedId !== sessionId)
    || typeof headerRecord.createdAt !== "string"
    || typeof headerRecord.updatedAt !== "string"
  ) {
    throw new Error(`Session file for '${sessionId ?? resolvedId ?? "unknown"}' has invalid metadata.`);
  }
  let updatedAt = headerRecord.updatedAt;
  let plan = restoreSessionPlan(headerRecord.plan);
  const messages: ConversationMessage[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    let entry: unknown;
    try {
      entry = JSON.parse(lines[index]!);
    } catch {
      // Tolerate a truncated trailing line caused by an unexpected crash.
      if (index === lines.length - 1) break;
      throw new Error(`Session file for '${resolvedId}' is malformed.`);
    }
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.updatedAt === "string") updatedAt = record.updatedAt;
    if (record.type === "message" && typeof record.message === "object" && record.message !== null) {
      messages.push(record.message as ConversationMessage);
    } else if (record.type === "plan") {
      plan = record.plan === null ? undefined : restoreSessionPlan(record.plan);
    }
  }
  return {
    id: resolvedId,
    createdAt: new Date(headerRecord.createdAt),
    updatedAt: new Date(updatedAt),
    messages: recoverSessionMessages(messages, liveToolCallIds),
    ...(plan === undefined ? {} : { plan }),
  };
}

async function statLatestSessionFile(
  directory: string,
  sessionId: string,
): Promise<{ path: string; format: "jsonl" | "json"; mtimeMs: number; size: number } | undefined> {
  const jsonl = sessionJsonlPath(directory, sessionId);
  const json = sessionJsonPath(directory, sessionId);
  const [jsonlStat, jsonStat] = await Promise.all([
    open(jsonl, "r").then(async (h) => {
      try {
        const s = await h.stat();
        return { path: jsonl, format: "jsonl" as const, mtimeMs: s.mtimeMs, size: s.size };
      } finally {
        await h.close().catch(() => undefined);
      }
    }).catch(() => undefined),
    open(json, "r").then(async (h) => {
      try {
        const s = await h.stat();
        return { path: json, format: "json" as const, mtimeMs: s.mtimeMs, size: s.size };
      } finally {
        await h.close().catch(() => undefined);
      }
    }).catch(() => undefined),
  ]);
  if (jsonlStat && jsonStat) {
    return jsonStat.mtimeMs > jsonlStat.mtimeMs ? jsonStat : jsonlStat;
  }
  return jsonlStat ?? jsonStat;
}

async function readSessionById(
  directory: string,
  sessionId: string,
  liveToolCallIds: ReadonlySet<string> = new Set(),
  preferred?: { path: string; format: "jsonl" | "json" },
): Promise<{ session: Session; format: "jsonl" | "json" } | undefined> {
  if (preferred) {
    try {
      const raw = await readFile(preferred.path, "utf8");
      return {
        session: preferred.format === "jsonl"
          ? parseSessionJsonl(raw, sessionId, liveToolCallIds)
          : restoreSession(JSON.parse(raw) as unknown, sessionId, liveToolCallIds),
        format: preferred.format,
      };
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      return undefined;
    }
  }
  try {
    const raw = await readFile(sessionJsonlPath(directory, sessionId), "utf8");
    return {
      session: parseSessionJsonl(raw, sessionId, liveToolCallIds),
      format: "jsonl",
    };
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
  try {
    const raw = await readFile(sessionJsonPath(directory, sessionId), "utf8");
    return {
      session: restoreSession(JSON.parse(raw) as unknown, sessionId, liveToolCallIds),
      format: "json",
    };
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export function recoverSessionMessages(
  messages: readonly ConversationMessage[],
  liveToolCallIds: ReadonlySet<string> = new Set(),
): readonly ConversationMessage[] {
  type PendingCall = {
    readonly messageIndex: number;
    readonly callIndex: number;
    readonly call: NonNullable<ConversationMessage["toolCalls"]>[number];
  };
  const pendingCalls: PendingCall[] = [];
  const results = new Map<number, Map<number, ConversationMessage>>();
  const orphanResults = new Set<number>();
  const recoverUnfinishedCalls = (): void => {
    for (const pending of pendingCalls.splice(0)) {
      if (liveToolCallIds.has(pending.call.id)) continue;
      const byCall = results.get(pending.messageIndex) ?? new Map<number, ConversationMessage>();
      byCall.set(pending.callIndex, {
        role: "tool",
        name: pending.call.name,
        toolCallId: pending.call.id,
        content: "Tool call not executed: the app restarted before it completed.",
        isError: true,
        ...(messages[pending.messageIndex]?.createdAt === undefined
          ? {}
          : { createdAt: messages[pending.messageIndex]!.createdAt }),
      });
      results.set(pending.messageIndex, byCall);
    }
  };

  // Call IDs are provider-generated and may be reused across turns. Pair results
  // only with calls still pending in the current assistant tool batch; never
  // let an old recovered failure consume a later turn's successful result.
  for (const [messageIndex, message] of messages.entries()) {
    if (message.role === "assistant") {
      if (pendingCalls.length > 0) recoverUnfinishedCalls();
      for (const [callIndex, call] of (message.toolCalls ?? []).entries()) {
        pendingCalls.push({ messageIndex, callIndex, call });
      }
      continue;
    }
    if (message.role === "user") {
      continue;
    }
    if (
      message.toolCallId
      && message.content === "Tool call not executed: the app restarted before it completed."
    ) {
      // Older builds could append a real result after this fabricated recovery
      // row. Ignore the placeholder when the actual result is still present in
      // the same tool batch, so old transcripts become readable again.
      let laterRealResult = false;
      for (let laterIndex = messageIndex + 1; laterIndex < messages.length; laterIndex += 1) {
        const later = messages[laterIndex]!;
        if (later.role === "assistant") break;
        if (
          later.role === "tool"
          && later.toolCallId === message.toolCallId
          && later.content !== "Tool call not executed: the app restarted before it completed."
        ) {
          laterRealResult = true;
          break;
        }
      }
      if (laterRealResult) {
        orphanResults.add(messageIndex);
        continue;
      }
    }
    const pendingIndex = message.toolCallId
      ? pendingCalls.findIndex((pending) => pending.call.id === message.toolCallId)
      : -1;
    if (pendingIndex < 0) {
      orphanResults.add(messageIndex);
      continue;
    }
    const [pending] = pendingCalls.splice(pendingIndex, 1);
    if (!pending) continue;
    const byCall = results.get(pending.messageIndex) ?? new Map<number, ConversationMessage>();
    byCall.set(pending.callIndex, message);
    results.set(pending.messageIndex, byCall);
  }
  if (pendingCalls.length > 0) recoverUnfinishedCalls();

  const recovered: ConversationMessage[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role === "tool") {
      if (!orphanResults.has(index)) continue;
      // Orphan results cannot be replayed as provider messages or user-facing prose.
      continue;
    }
    recovered.push(message);
    if (message.role !== "assistant" || !message.toolCalls?.length) continue;
    recovered.push(...[...(results.get(index)?.entries() ?? [])]
      .sort(([left], [right]) => left - right)
      .map(([, result]) => result));
  }
  return recovered;
}

function restoreSession(
  value: unknown,
  sessionId: string,
  liveToolCallIds: ReadonlySet<string> = new Set(),
): Session {
  if (typeof value !== "object" || value === null || !Array.isArray((value as { messages?: unknown }).messages)) {
    throw new Error(`Session file for '${sessionId}' is malformed.`);
  }
  const record = value as {
    id?: unknown;
    createdAt?: unknown;
    updatedAt?: unknown;
    messages: unknown[];
    plan?: unknown;
  };
  if (record.id !== sessionId || typeof record.createdAt !== "string" || typeof record.updatedAt !== "string") {
    throw new Error(`Session file for '${sessionId}' has invalid metadata.`);
  }
  const plan = restoreSessionPlan(record.plan);
  return {
    id: sessionId,
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    messages: recoverSessionMessages(record.messages as ConversationMessage[], liveToolCallIds),
    ...(plan === undefined ? {} : { plan }),
  };
}

function restoreSessionPlan(value: unknown): SessionPlan | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as { steps?: unknown; explanation?: unknown };
  if (!Array.isArray(record.steps) || record.steps.length === 0) return undefined;
  const steps: SessionPlanStep[] = [];
  let activeCount = 0;
  for (const value of record.steps) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const step = value as { title?: unknown; status?: unknown };
    if (typeof step.title !== "string" || !step.title.trim() || step.title.length > 200
      || (step.status !== "pending" && step.status !== "in_progress"
        && step.status !== "completed" && step.status !== "cancelled")) return undefined;
    if (step.status === "in_progress") activeCount += 1;
    steps.push({ title: step.title, status: step.status });
  }
  if (activeCount > 1) return undefined;
  return {
    steps,
    ...(typeof record.explanation === "string" && record.explanation.length > 0
      ? { explanation: record.explanation.slice(0, 500) }
      : {}),
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        const index = nextIndex++;
        if (index >= items.length) return;
        results[index] = await map(items[index]!);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

export async function listPersistentSessions(directory: string): Promise<Session[]> {
  let files: string[];
  try {
    files = await readdir(directory);
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }

  const sessionFiles = await resolveSessionFiles(directory, files);
  const sessions = await mapWithConcurrency(sessionFiles, 6, async (file) => {
    try {
      const raw = await readFile(join(directory, file), "utf8");
      if (file.endsWith(".jsonl")) {
        return parseSessionJsonl(raw, undefined);
      }
      const value: unknown = JSON.parse(raw);
      const sessionId = typeof value === "object" && value !== null
        ? (value as { id?: unknown }).id
        : undefined;
      if (typeof sessionId !== "string") return undefined;
      return restoreSession(value, sessionId);
    } catch {
      return undefined;
    }
  });

  return sessions
    .filter((session): session is Session => session !== undefined)
    .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
}

export interface PersistentSessionSummary {
  readonly id: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly title?: string;
  readonly preview: string;
  readonly mode: "default" | "plan" | "goal" | "learn";
}

const SESSION_SUMMARY_HEADER_BYTES = 64 * 1024;

function readJsonStringProperty(source: string, property: string): string | undefined {
  const match = new RegExp(`"${property}"\\s*:\\s*("(?:\\\\.|[^"\\\\])*")`).exec(source);
  if (!match) return undefined;
  try {
    const value: unknown = JSON.parse(match[1]!);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

function readSessionPreview(header: string): string {
  const match = /"role"\s*:\s*"user"[\s\S]{0,256}?"content"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(header);
  if (!match) return "";
  try {
    const preview: unknown = JSON.parse(`"${match[1]}"`);
    return typeof preview === "string" ? preview.slice(0, 120) : "";
  } catch {
    return "";
  }
}

/** Read only session headers and sidecar metadata for fast workspace/session lists. */
export async function listPersistentSessionSummaries(
  directory: string,
  options: { readonly limit?: number } = {},
): Promise<PersistentSessionSummary[]> {
  let files: string[];
  try {
    files = await readdir(directory);
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }

  const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit ?? 500)));
  const sessionFiles = await resolveSessionFiles(directory, files);
  const indexedMtimes = listIndexedSessionMtimes(directory);
  const seenIds = new Set<string>();

  await mapWithConcurrency(sessionFiles, 8, async (file) => {
    const filePath = join(directory, file);
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(filePath, "r");
      const fileStat = await handle.stat();
      const buffer = Buffer.allocUnsafe(SESSION_SUMMARY_HEADER_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const header = buffer.toString("utf8", 0, bytesRead);
      const id = readJsonStringProperty(header, "id");
      const createdAt = readJsonStringProperty(header, "createdAt");
      let updatedAt = readJsonStringProperty(header, "updatedAt");
      if (!id || !createdAt || !updatedAt) return;
      seenIds.add(id);

      let metaMtime = 0;
      try {
        const metaHandle = await open(sessionMetadataPath(directory, id), "r");
        try {
          metaMtime = (await metaHandle.stat()).mtimeMs;
        } finally {
          await metaHandle.close().catch(() => undefined);
        }
      } catch {
        // No sidecar metadata file
      }
      const combinedMtime = Math.max(fileStat.mtimeMs, metaMtime);
      if ((indexedMtimes.get(id) ?? -1) === combinedMtime) return;

      if (file.endsWith(".jsonl")) {
        const headerUpdatedMs = Date.parse(updatedAt);
        if (!Number.isFinite(headerUpdatedMs) || fileStat.mtimeMs > headerUpdatedMs) {
          updatedAt = new Date(fileStat.mtimeMs).toISOString();
        }
      }
      const metadata = await readSessionMetadataPath(sessionMetadataPath(directory, id));
      upsertIndexedSession(directory, {
        id,
        ...(metadata.title === undefined ? {} : { title: metadata.title }),
        preview: readSessionPreview(header),
        mode: metadata.mode ?? "default",
        ...(metadata.model === undefined ? {} : { model: metadata.model }),
        ...(metadata.traceId === undefined ? {} : { traceId: metadata.traceId }),
        ...(metadata.goal === undefined ? {} : { goalJson: JSON.stringify(metadata.goal) }),
        isSubagent: id.startsWith("subagent-"),
        createdAt: Date.parse(createdAt),
        updatedAt: Date.parse(updatedAt),
        indexedMtime: combinedMtime,
      });
    } catch {
      // Ignore corrupt session file
    } finally {
      await handle?.close().catch(() => undefined);
    }
  });

  for (const indexedId of indexedMtimes.keys()) {
    if (!seenIds.has(indexedId)) {
      deleteIndexedSession(directory, indexedId);
    }
  }

  return listIndexedSessionSummaries(directory, limit).map((row) => {
    const sanitizedTitle = row.title ? sanitizeStoredSessionTitle(row.title) : undefined;
    return {
      id: row.id,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      ...(sanitizedTitle ? { title: sanitizedTitle } : {}),
      preview: row.preview,
      mode: (row.mode === "plan" || row.mode === "goal" || row.mode === "learn" ? row.mode : "default"),
    };
  });
}

export interface PersistentSessionSearchSnippet {
  readonly text: string;
  readonly ranges: readonly { readonly start: number; readonly end: number }[];
  readonly messageIndex: number;
  readonly role: "user" | "assistant";
  readonly prefix: boolean;
  readonly suffix: boolean;
}

export interface PersistentSessionSearchHit {
  readonly sessionId: string;
  readonly title: string;
  readonly updatedAt: Date;
  readonly titleMatch: boolean;
  readonly totalMatches: number;
  readonly snippets: readonly PersistentSessionSearchSnippet[];
  readonly context?: readonly PersistentSessionSearchContext[];
}

export interface PersistentSessionSearchContext {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly messageIndex: number;
  readonly matched?: boolean;
  readonly truncated?: boolean;
}

export interface PersistentSessionSearchOptions {
  readonly limit?: number;
  readonly excludeSessionId?: string;
  readonly hydrate?: number;
}

const MAX_SEARCH_QUERY_CHARS = 200;
const MAX_SEARCH_DOC_CHARS = 8_000;
const MAX_SEARCH_SESSION_CHARS = 512_000;
const MAX_SEARCH_POSITIONS_PER_DOC = 200;
const MAX_SEARCH_SNIPPETS_PER_DOC = 2;
const MAX_SEARCH_SNIPPETS_PER_SESSION = 3;
const SEARCH_SNIPPET_RADIUS = 40;
const SEARCH_SNIPPET_MAX_CHARS = 140;
const SEARCH_SNIPPET_MERGE_GAP = 24;
const SEARCH_CONTEXT_RADIUS = 2;
const SEARCH_CONTEXT_MAX_MESSAGES = 5;
const SEARCH_CONTEXT_MESSAGE_CHARS = 480;

interface SearchDocument {
  readonly messageIndex: number;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly truncated: boolean;
}

interface SearchSession {
  readonly session: Session;
  readonly title: string;
  readonly documents: readonly SearchDocument[];
  readonly titleText?: string;
}

interface SearchWindow {
  start: number;
  end: number;
}

function flattenSearchText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim();
}

function occurrences(text: string, query: string): number[] {
  const foldedText = text.toLocaleLowerCase();
  const foldedQuery = query.toLocaleLowerCase();
  const preservesOffsets = foldedText.length === text.length
    && foldedQuery.length === query.length;
  const haystack = preservesOffsets ? foldedText : text;
  const needle = preservesOffsets ? foldedQuery : query;
  const matches: number[] = [];
  let offset = 0;
  while (matches.length < MAX_SEARCH_POSITIONS_PER_DOC) {
    const position = haystack.indexOf(needle, offset);
    if (position < 0) break;
    matches.push(position);
    offset = position + needle.length;
  }
  return matches;
}

function buildSearchSnippets(
  text: string,
  query: string,
  messageIndex: number,
  role: "user" | "assistant",
): PersistentSessionSearchSnippet[] {
  const positions = occurrences(text, query);
  const windows: SearchWindow[] = [];
  for (const position of positions) {
    const start = Math.max(0, position - SEARCH_SNIPPET_RADIUS);
    const end = Math.min(text.length, position + query.length + SEARCH_SNIPPET_RADIUS);
    const last = windows.at(-1);
    if (last && position - last.end <= SEARCH_SNIPPET_MERGE_GAP) {
      last.end = Math.max(last.end, end);
    } else {
      windows.push({ start, end });
    }
  }

  const maxSnippetLength = Math.max(SEARCH_SNIPPET_MAX_CHARS, query.length + SEARCH_SNIPPET_RADIUS);
  return windows.slice(0, MAX_SEARCH_SNIPPETS_PER_DOC).flatMap((window) => {
    let start = window.start;
    let end = window.end;
    if (end - start > maxSnippetLength) {
      const firstMatch = positions.find((position) => position >= start && position < end) ?? start;
      start = Math.max(window.start, firstMatch - SEARCH_SNIPPET_RADIUS);
      end = Math.min(window.end, start + maxSnippetLength);
      start = Math.max(window.start, end - maxSnippetLength);
    }
    const ranges = positions
      .filter((position) => position >= start && position < end)
      .map((position) => ({ start: position - start, end: position - start + query.length }));
    if (!ranges.length) return [];
    return [{
      text: text.slice(start, end),
      ranges,
      prefix: start > 0,
      suffix: end < text.length,
      messageIndex,
      role,
    }];
  });
}

function documentsForSession(session: Session): SearchDocument[] {
  const documents: SearchDocument[] = [];
  let usedChars = 0;
  for (const [messageIndex, message] of session.messages.entries()) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (!message.content.trim() || usedChars >= MAX_SEARCH_SESSION_CHARS) continue;
    const flattened = flattenSearchText(message.content);
    const remaining = MAX_SEARCH_SESSION_CHARS - usedChars;
    const text = flattened.slice(0, Math.min(MAX_SEARCH_DOC_CHARS, remaining));
    if (!text) continue;
    usedChars += text.length;
    documents.push({
      messageIndex,
      role: message.role,
      text,
      truncated: text.length < flattened.length,
    });
  }
  return documents;
}

function hitContext(
  documents: readonly SearchDocument[],
  messageIndex: number,
): PersistentSessionSearchContext[] {
  const anchor = documents.findIndex((document) => document.messageIndex === messageIndex);
  if (anchor < 0) return [];
  const start = Math.max(0, anchor - SEARCH_CONTEXT_RADIUS);
  const end = Math.min(documents.length, anchor + SEARCH_CONTEXT_RADIUS + 1);
  return documents.slice(start, end).slice(0, SEARCH_CONTEXT_MAX_MESSAGES).map((document) => ({
    role: document.role,
    text: document.text.slice(0, SEARCH_CONTEXT_MESSAGE_CHARS),
    messageIndex: document.messageIndex,
    ...(document.messageIndex === messageIndex ? { matched: true } : {}),
    ...(document.truncated || document.text.length > SEARCH_CONTEXT_MESSAGE_CHARS
      ? { truncated: true }
      : {}),
  }));
}

export interface PersistentSessionMetadata {
  readonly title?: string;
  readonly workflowProfile?: string;
  readonly model?: string;
  readonly traceId?: string;
  readonly mode?: "default" | "plan" | "goal" | "learn";
  readonly goal?: PersistentSessionGoal | undefined;
}

export type PersistentSessionGoalStatus = "active" | "paused" | "blocked" | "complete";

/** Durable goal state belongs to a conversation, alongside its selected mode. */
export interface PersistentSessionGoal {
  readonly objective: string;
  readonly status: PersistentSessionGoalStatus;
  readonly progress?: string;
  readonly evidence?: readonly string[];
  readonly stopReason?: string;
  readonly updatedAt: string;
}

export interface PersistentSessionUsage {
  readonly timestamp: string;
  readonly source: "chat" | "web_search" | "tool" | "compaction" | "learning";
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly contextWindow?: number;
  readonly contextBreakdown?: ContextTokenBreakdown;
  readonly skillCount?: number;
  readonly messageCount?: number;
  readonly messagePrefixHash?: string;
  readonly requests?: number;
  readonly tokensPerSecond?: number;
  readonly runId: string;
  readonly roundId: string;
  readonly providerId: string;
  readonly model: string;
  readonly toolName?: string;
}

export interface PersistentSessionUsageSummary {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheInputTokens: number;
  readonly cacheReported: boolean;
  readonly calls: number;
  readonly bySource: Readonly<Record<PersistentSessionUsage["source"], {
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly cacheInputTokens: number;
    readonly cacheReported: boolean;
    readonly requests: number;
    readonly recentSpeed: readonly number[];
  }>>;
  readonly latestChat?: PersistentSessionUsageSummaryEntry;
  readonly contextUsage?: PersistentSessionContextUsage;
  readonly recent: readonly PersistentSessionUsageSummaryEntry[];
}

export type PersistentSessionUsageSummaryEntry = Omit<
  PersistentSessionUsage,
  "messageCount" | "messagePrefixHash"
>;

export interface PersistentSessionContextUsage {
  readonly usedTokens: number;
  readonly source: "usage" | "estimate";
  readonly contextWindow?: number;
  readonly latestRequestAt?: string;
  readonly breakdown?: ContextTokenBreakdown;
  readonly skillCount?: number;
}

export interface ContextTokenBreakdown {
  readonly system: number;
  readonly tools: number;
  readonly skills: number;
  readonly messages: number;
  readonly other: number;
}

export function createSessionUsageAnchor(
  messages: readonly ConversationMessage[],
): Pick<PersistentSessionUsage, "messageCount" | "messagePrefixHash"> {
  return {
    messageCount: messages.length,
    messagePrefixHash: createHash("sha256")
      .update(JSON.stringify(messages))
      .digest("hex"),
  };
}

export function estimatePersistentSessionContextUsage(
  messages: readonly ConversationMessage[],
  latestChat: PersistentSessionUsage | undefined,
  selectedModel?: string,
  options?: {
    readonly invalidateAnchor?: boolean;
  },
): PersistentSessionContextUsage {
  const anchorMessageCount = latestChat?.messageCount;
  const modelMatches = latestChat !== undefined
    && (selectedModel === undefined || latestChat.model === selectedModel);
  const totalPromptTokens = latestChat === undefined
    ? undefined
    : latestChat.inputTokens
      + (latestChat.cacheReadTokens ?? 0)
      + (latestChat.cacheWriteTokens ?? 0);
  const anchorMatches = options?.invalidateAnchor !== true
    && latestChat !== undefined
    && totalPromptTokens !== undefined
    && anchorMessageCount !== undefined
    && latestChat.messagePrefixHash !== undefined
    && anchorMessageCount <= messages.length
    && modelMatches
    && createSessionUsageAnchor(messages.slice(0, anchorMessageCount)).messagePrefixHash
      === latestChat.messagePrefixHash;

  if (anchorMatches && latestChat && totalPromptTokens !== undefined) {
    const trailingMessages = estimateConversationTokens(messages.slice(anchorMessageCount));
    const breakdown = latestChat.contextBreakdown
      ? {
          ...latestChat.contextBreakdown,
          messages: latestChat.contextBreakdown.messages + trailingMessages,
        }
      : undefined;
    return {
      usedTokens: totalPromptTokens + trailingMessages,
      source: "usage",
      ...(latestChat.contextWindow === undefined
        ? {}
        : { contextWindow: latestChat.contextWindow }),
      latestRequestAt: latestChat.timestamp,
      ...(breakdown === undefined ? {} : { breakdown }),
      ...(latestChat.skillCount === undefined ? {} : { skillCount: latestChat.skillCount }),
    };
  }

  return {
    usedTokens: estimateConversationTokens(messages),
    source: "estimate",
    ...(latestChat?.contextWindow === undefined || !modelMatches
      ? {}
      : { contextWindow: latestChat.contextWindow }),
  };
}

const usageWrites = new Map<string, Promise<void>>();

export async function appendPersistentSessionUsage(
  directory: string,
  sessionId: string,
  usage: Omit<PersistentSessionUsage, "timestamp">,
): Promise<void> {
  const target = sessionUsagePath(directory, sessionId);
  const previous = usageWrites.get(target) ?? Promise.resolve();
  let release = (): void => {};
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  const tail = previous.then(() => gate);
  usageWrites.set(target, tail);
  await previous;

  try {
    await mkdir(dirname(target), { recursive: true });
    const entry: PersistentSessionUsage = {
      ...usage,
      timestamp: new Date().toISOString(),
    };
    await appendFile(target, `${JSON.stringify(entry)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } finally {
    release();
    if (usageWrites.get(target) === tail) usageWrites.delete(target);
  }
}

export async function readPersistentSessionUsage(
  directory: string,
  sessionId: string,
): Promise<PersistentSessionUsage[]> {
  const target = sessionUsagePath(directory, sessionId);
  const pending = usageWrites.get(target);
  if (pending) await pending;
  try {
    const lines = (await readFile(target, "utf8")).split("\n").filter(Boolean);
    return lines.flatMap((line) => {
      try {
        const entry: unknown = JSON.parse(line);
        return isPersistentSessionUsage(entry) ? [entry] : [];
      } catch {
        return [];
      }
    });
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
}

export async function summarizePersistentSessionUsage(
  directory: string,
  sessionId: string,
  options: {
    readonly messages?: readonly ConversationMessage[];
    readonly selectedModel?: string;
    readonly providerId?: string;
    readonly providerReplayIdentity?: string;
    readonly compactionSnapshot?: CompactionSnapshot;
    readonly compactedMessages?: readonly ConversationMessage[];
  } = {},
): Promise<PersistentSessionUsageSummary> {
  const entries = await readPersistentSessionUsage(directory, sessionId);
  const sources = {
    chat: {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheInputTokens: 0,
      cacheReported: false,
      requests: 0,
      recentSpeed: [] as number[],
    },
    web_search: {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheInputTokens: 0,
      cacheReported: false,
      requests: 0,
      recentSpeed: [] as number[],
    },
    tool: {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheInputTokens: 0,
      cacheReported: false,
      requests: 0,
      recentSpeed: [] as number[],
    },
    compaction: {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheInputTokens: 0,
      cacheReported: false,
      requests: 0,
      recentSpeed: [] as number[],
    },
    learning: {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheInputTokens: 0,
      cacheReported: false,
      requests: 0,
      recentSpeed: [] as number[],
    },
  };
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let cacheInputTokens = 0;
  let cacheReported = false;

  for (const entry of entries) {
    const source = sources[entry.source];
    source.calls += 1;
    source.inputTokens += entry.inputTokens;
    source.outputTokens += entry.outputTokens;
    source.cacheReadTokens += entry.cacheReadTokens ?? 0;
    source.cacheWriteTokens += entry.cacheWriteTokens ?? 0;
    source.requests += entry.requests ?? 0;
    if (entry.source === "chat" && entry.tokensPerSecond !== undefined) {
      source.recentSpeed.push(entry.tokensPerSecond);
    }
    inputTokens += entry.inputTokens;
    outputTokens += entry.outputTokens;
    if (entry.cacheReadTokens !== undefined) {
      cacheReported = true;
      source.cacheReported = true;
      cacheReadTokens += entry.cacheReadTokens;
      const reportedInput = entry.inputTokens
        + entry.cacheReadTokens
        + (entry.cacheWriteTokens ?? 0);
      source.cacheInputTokens += reportedInput;
      cacheInputTokens += reportedInput;
    }
    cacheWriteTokens += entry.cacheWriteTokens ?? 0;
  }

  const latestChatAnchor = [...entries].reverse()
    .find((entry) => entry.source === "chat");
  let contextUsage: PersistentSessionContextUsage | undefined;
  if (options.messages !== undefined) {
    const snapshot = options.compactionSnapshot
      ?? (options.compactedMessages === undefined
        ? await readCompactionSnapshot(directory, sessionId)
        : undefined);
    let effectiveMessages = options.compactedMessages;
    if (effectiveMessages === undefined && snapshot) {
      const providerId = options.providerId ?? snapshot.providerId;
      const model = options.selectedModel ?? snapshot.model;
      const replayIdentity = options.providerReplayIdentity
        ?? (options.selectedModel === undefined || options.selectedModel === snapshot.model
          ? snapshot.providerReplayIdentity
          : undefined);
      effectiveMessages = projectCompactedMessages(
        snapshot,
        options.messages,
        providerId,
        model,
        replayIdentity,
      );
    }
    if (effectiveMessages !== undefined) {
      const anchorPredatesCompaction = latestChatAnchor === undefined
        || snapshot === undefined
        || (latestChatAnchor.messageCount !== undefined
          && latestChatAnchor.messageCount <= snapshot.sourceMessageCount)
        || Date.parse(latestChatAnchor.timestamp) < Date.parse(snapshot.updatedAt);
      contextUsage = anchorPredatesCompaction
        ? estimatePersistentSessionContextUsage(
            effectiveMessages,
            latestChatAnchor,
            options.selectedModel,
            { invalidateAnchor: true },
          )
        : estimatePersistentSessionContextUsage(
            options.messages,
            latestChatAnchor,
            options.selectedModel,
          );
    } else {
      contextUsage = estimatePersistentSessionContextUsage(
        options.messages,
        latestChatAnchor,
        options.selectedModel,
      );
    }
  }
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheInputTokens,
    cacheReported,
    calls: entries.length,
    bySource: {
      chat: { ...sources.chat, recentSpeed: sources.chat.recentSpeed.slice(-30) },
      web_search: { ...sources.web_search, recentSpeed: [] },
      tool: { ...sources.tool, recentSpeed: [] },
      compaction: { ...sources.compaction, recentSpeed: [] },
      learning: { ...sources.learning, recentSpeed: [] },
    },
    ...(latestChatAnchor === undefined
      ? {}
      : { latestChat: toUsageSummaryEntry(latestChatAnchor) }),
    ...(contextUsage === undefined ? {} : { contextUsage }),
    recent: entries.slice(-20).reverse().map(toUsageSummaryEntry),
  };
}

function toUsageSummaryEntry(
  entry: PersistentSessionUsage,
): PersistentSessionUsageSummaryEntry {
  const {
    messageCount: _messageCount,
    messagePrefixHash: _messagePrefixHash,
    ...summaryEntry
  } = entry;
  return summaryEntry;
}

function isPersistentSessionUsage(value: unknown): value is PersistentSessionUsage {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<PersistentSessionUsage>;
  return typeof entry.timestamp === "string"
    && (entry.source === "chat"
      || entry.source === "web_search"
      || entry.source === "tool"
      || entry.source === "compaction"
      || entry.source === "learning")
    && typeof entry.inputTokens === "number"
    && typeof entry.outputTokens === "number"
    && typeof entry.runId === "string"
    && typeof entry.roundId === "string"
    && typeof entry.providerId === "string"
    && typeof entry.model === "string"
    && (entry.contextWindow === undefined
      || (Number.isSafeInteger(entry.contextWindow)
        && entry.contextWindow > 0
        && entry.contextWindow <= 10_000_000))
    && (entry.skillCount === undefined
      || (Number.isSafeInteger(entry.skillCount) && entry.skillCount >= 0))
    && (entry.contextBreakdown === undefined || isContextTokenBreakdown(entry.contextBreakdown))
    && (entry.messageCount === undefined
      || (Number.isSafeInteger(entry.messageCount) && entry.messageCount >= 0))
    && (entry.messagePrefixHash === undefined
      || /^[a-f0-9]{64}$/.test(entry.messagePrefixHash))
    && (entry.requests === undefined
      || (Number.isSafeInteger(entry.requests) && entry.requests >= 0))
    && (entry.tokensPerSecond === undefined
      || (Number.isFinite(entry.tokensPerSecond) && entry.tokensPerSecond > 0));
}

function isContextTokenBreakdown(value: unknown): value is ContextTokenBreakdown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const breakdown = value as Partial<ContextTokenBreakdown>;
  return [breakdown.system, breakdown.tools, breakdown.skills, breakdown.messages, breakdown.other]
    .every((tokens) => Number.isSafeInteger(tokens) && Number(tokens) >= 0);
}

const metadataWrites = new Map<string, Promise<void>>();

async function readSessionMetadataPath(path: string): Promise<PersistentSessionMetadata> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    if (typeof value !== "object" || value === null) return {};
    const record = value as {
      title?: unknown;
      workflowProfile?: unknown;
      model?: unknown;
      traceId?: unknown;
      mode?: unknown;
      goal?: unknown;
    };
    const goal = restorePersistentSessionGoal(record.goal);
    const title = typeof record.title === "string"
      ? sanitizeStoredSessionTitle(record.title)
      : undefined;
    return {
      ...(title ? { title } : {}),
      ...(typeof record.workflowProfile === "string" && record.workflowProfile.trim()
        ? { workflowProfile: record.workflowProfile.trim() }
        : {}),
      ...(typeof record.model === "string" && record.model.trim()
        ? { model: record.model.trim() }
        : {}),
      ...(typeof record.traceId === "string" && record.traceId.trim()
        ? { traceId: record.traceId.trim() }
        : {}),
      ...(record.mode === "plan" || record.mode === "goal" || record.mode === "learn"
        ? { mode: record.mode }
        : {}),
      ...(goal === undefined ? {} : { goal }),
    };
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw error;
  }
}

function restorePersistentSessionGoal(value: unknown): PersistentSessionGoal | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Partial<PersistentSessionGoal>;
  if (typeof record.objective !== "string" || !record.objective.trim() || record.objective.length > 4_000
    || (record.status !== "active" && record.status !== "paused"
      && record.status !== "blocked" && record.status !== "complete")
    || typeof record.updatedAt !== "string" || !Number.isFinite(Date.parse(record.updatedAt))) return undefined;
  if (record.progress !== undefined && (typeof record.progress !== "string" || record.progress.length > 8_000)) return undefined;
  if (record.stopReason !== undefined && (typeof record.stopReason !== "string" || record.stopReason.length > 2_000)) return undefined;
  if (record.evidence !== undefined
    && (!Array.isArray(record.evidence) || record.evidence.length > 100
      || record.evidence.some((item) => typeof item !== "string" || item.length > 2_000))) return undefined;
  return {
    objective: record.objective.trim(),
    status: record.status,
    updatedAt: record.updatedAt,
    ...(record.progress === undefined ? {} : { progress: record.progress }),
    ...(record.evidence === undefined ? {} : { evidence: record.evidence }),
    ...(record.stopReason === undefined ? {} : { stopReason: record.stopReason }),
  };
}

async function updateSessionMetadata(
  directory: string,
  sessionId: string,
  patch: Partial<PersistentSessionMetadata> | ((current: PersistentSessionMetadata) => Partial<PersistentSessionMetadata> | undefined),
  onlyIfTitleIsMissing = false,
): Promise<boolean> {
  const target = sessionMetadataPath(directory, sessionId);
  const previous = metadataWrites.get(target) ?? Promise.resolve();
  let release = (): void => {};
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  const tail = previous.then(() => gate);
  metadataWrites.set(target, tail);
  await previous;

  try {
    const current = await readSessionMetadataPath(target);
    if (onlyIfTitleIsMissing && current.title) return false;
    const changes = typeof patch === "function" ? patch(current) : patch;
    if (changes === undefined) return false;
    const next = { ...current, ...changes };
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(next), {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporary, target);
      if (hasWorkspaceIndexDb(directory)) {
        replaceIndexedSessionMetadata(directory, sessionId, {
          ...(next.title === undefined ? {} : { title: next.title }),
          ...(next.mode === undefined ? {} : { mode: next.mode }),
          ...(next.model === undefined ? {} : { model: next.model }),
          ...(next.traceId === undefined ? {} : { traceId: next.traceId }),
          goalJson: next.goal === undefined ? null : JSON.stringify(next.goal),
        });
      }
      const resolvedDir = resolve(directory);
      const key = fileKey(sessionId);
      searchSessionCache.delete(`${resolvedDir}:${key}.jsonl`);
      searchSessionCache.delete(`${resolvedDir}:${key}.json`);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
    return true;
  } finally {
    release();
    if (metadataWrites.get(target) === tail) metadataWrites.delete(target);
  }
}

const searchSessionCache = new Map<string, {
  readonly mtimeMs: number;
  readonly entry: SearchSession;
}>();

async function loadSearchableSessions(
  directory: string,
  excludeSessionId?: string,
): Promise<SearchSession[]> {
  let files: string[];
  try {
    files = await readdir(directory);
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
  const resolvedDir = resolve(directory);
  const sessionFiles = await resolveSessionFiles(resolvedDir, files);
  const loaded = await mapWithConcurrency(sessionFiles, 6, async (file) => {
    const filePath = join(resolvedDir, file);
    const cacheKey = `${resolvedDir}:${file}`;
    try {
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      let mtimeMs = 0;
      try {
        handle = await open(filePath, "r");
        mtimeMs = (await handle.stat()).mtimeMs;
      } finally {
        await handle?.close().catch(() => undefined);
      }
      const cached = searchSessionCache.get(cacheKey);
      if (cached && cached.mtimeMs === mtimeMs) {
        const sid = cached.entry.session.id;
        if (sid.startsWith("subagent-") || sid === excludeSessionId) return undefined;
        return cached.entry;
      }
      const raw = await readFile(filePath, "utf8");
      let session: Session | undefined;
      if (file.endsWith(".jsonl")) {
        session = parseSessionJsonl(raw, undefined);
      } else {
        const value: unknown = JSON.parse(raw);
        const sessionId = typeof value === "object" && value !== null
          ? (value as { id?: unknown }).id
          : undefined;
        if (typeof sessionId === "string") session = restoreSession(value, sessionId);
      }
      if (!session) return undefined;
      const customTitle = await readPersistentSessionTitle(resolvedDir, session.id);
      const fallbackTitle = session.messages.find((message) => message.role === "user")?.content;
      const title = customTitle
        ?? (flattenSearchText(fallbackTitle ?? "").slice(0, 60) || "新对话");
      const entry: SearchSession = {
        session,
        title,
        documents: documentsForSession(session),
        ...(customTitle === undefined ? {} : { titleText: flattenSearchText(customTitle) }),
      };
      if (searchSessionCache.size > 500) searchSessionCache.clear();
      searchSessionCache.set(cacheKey, { mtimeMs, entry });
      if (session.id.startsWith("subagent-") || session.id === excludeSessionId) return undefined;
      return entry;
    } catch {
      return undefined;
    }
  });
  return loaded.filter((item): item is SearchSession => item !== undefined);
}

export async function searchPersistentSessions(
  directory: string,
  query: string,
  options: PersistentSessionSearchOptions | number = {},
): Promise<PersistentSessionSearchHit[]> {
  const searchOptions = typeof options === "number" ? { limit: options } : options;
  const normalizedQuery = flattenSearchText(query).slice(0, MAX_SEARCH_QUERY_CHARS);
  if (!normalizedQuery) return [];
  const maxSessions = Number.isFinite(searchOptions.limit)
    ? Math.max(1, Math.min(50, Math.trunc(searchOptions.limit ?? 20)))
    : 20;

  const searchable = await loadSearchableSessions(directory, searchOptions.excludeSessionId);
  const groupedHits: Array<{
    session: SearchSession;
    titleMatch: boolean;
    totalMatches: number;
    snippets: PersistentSessionSearchSnippet[];
  }> = [];
  for (const entry of searchable) {
    const { session } = entry;
    const titlePositions = entry.titleText ? occurrences(entry.titleText, normalizedQuery) : [];
    const titleMatch = titlePositions.length > 0;
    let totalMatches = titlePositions.length;
    const snippets: PersistentSessionSearchSnippet[] = [];

    for (const document of entry.documents) {
      const positions = occurrences(document.text, normalizedQuery);
      totalMatches += positions.length;
      const messageSnippets = buildSearchSnippets(
        document.text,
        normalizedQuery,
        document.messageIndex,
        document.role,
      );
      snippets.push(...messageSnippets);
    }

    if (titleMatch || totalMatches > 0) {
      groupedHits.push({
        session: entry,
        titleMatch,
        totalMatches,
        snippets: snippets.slice(0, MAX_SEARCH_SNIPPETS_PER_SESSION),
      });
    }
  }

  groupedHits.sort((left, right) => {
    if (left.titleMatch !== right.titleMatch) return left.titleMatch ? -1 : 1;
    if (left.totalMatches !== right.totalMatches) return right.totalMatches - left.totalMatches;
    const updated = right.session.session.updatedAt.getTime()
      - left.session.session.updatedAt.getTime();
    return updated || left.session.session.id.localeCompare(right.session.session.id);
  });

  const hydrateCount = Number.isFinite(searchOptions.hydrate)
    ? Math.max(0, Math.min(maxSessions, Math.trunc(searchOptions.hydrate ?? 0)))
    : 0;
  return groupedHits.slice(0, maxSessions).map((group, sessionIndex) => {
    const hit: PersistentSessionSearchHit = {
      sessionId: group.session.session.id,
      title: group.session.title,
      updatedAt: group.session.session.updatedAt,
      titleMatch: group.titleMatch,
      totalMatches: group.totalMatches,
      snippets: group.snippets,
    };
    const firstMessageIndex = group.snippets[0]?.messageIndex;
    return sessionIndex < hydrateCount && firstMessageIndex !== undefined
      ? {
          ...hit,
          context: hitContext(group.session.documents, firstMessageIndex),
        }
      : hit;
  });
}

export async function readPersistentSessionTitle(
  directory: string,
  sessionId: string,
): Promise<string | undefined> {
  return (await readSessionMetadataPath(sessionMetadataPath(directory, sessionId))).title;
}

export async function writePersistentSessionTitle(
  directory: string,
  sessionId: string,
  title: string,
): Promise<void> {
  await updateSessionMetadata(directory, sessionId, { title: title.trim() });
}

export async function writePersistentSessionTitleIfMissing(
  directory: string,
  sessionId: string,
  title: string,
): Promise<boolean> {
  const sanitized = sanitizeStoredSessionTitle(title);
  if (!sanitized) return false;
  return updateSessionMetadata(
    directory,
    sessionId,
    { title: sanitized },
    true,
  );
}

export async function readPersistentWorkflowProfile(
  directory: string,
  sessionId: string,
): Promise<string | undefined> {
  return (await readSessionMetadataPath(sessionMetadataPath(directory, sessionId))).workflowProfile;
}

export async function writePersistentWorkflowProfile(
  directory: string,
  sessionId: string,
  workflowProfile: string,
): Promise<void> {
  await updateSessionMetadata(directory, sessionId, { workflowProfile });
}

export async function readPersistentSessionModel(
  directory: string,
  sessionId: string,
): Promise<string | undefined> {
  return (await readSessionMetadataPath(sessionMetadataPath(directory, sessionId))).model;
}

export async function writePersistentSessionModel(
  directory: string,
  sessionId: string,
  model: string,
): Promise<void> {
  const normalized = model.trim();
  if (!normalized || normalized.length > 300) {
    throw new Error("A model id between 1 and 300 characters is required.");
  }
  await updateSessionMetadata(directory, sessionId, { model: normalized });
}

export async function readPersistentSessionMode(
  directory: string,
  sessionId: string,
): Promise<"default" | "plan" | "goal" | "learn"> {
  return (await readSessionMetadataPath(sessionMetadataPath(directory, sessionId))).mode ?? "default";
}

export async function writePersistentSessionMode(
  directory: string,
  sessionId: string,
  mode: "default" | "plan" | "goal" | "learn",
): Promise<void> {
  if (mode !== "default" && mode !== "plan" && mode !== "goal" && mode !== "learn") {
    throw new Error("A valid session mode is required.");
  }
  await updateSessionMetadata(directory, sessionId, { mode });
}

export async function readPersistentSessionGoal(
  directory: string,
  sessionId: string,
): Promise<PersistentSessionGoal | undefined> {
  return (await readSessionMetadataPath(sessionMetadataPath(directory, sessionId))).goal;
}

export async function writePersistentSessionGoal(
  directory: string,
  sessionId: string,
  goal: PersistentSessionGoal | undefined,
): Promise<void> {
  if (goal !== undefined && !restorePersistentSessionGoal(goal)) {
    throw new Error("A valid session goal is required.");
  }
  await updateSessionMetadata(directory, sessionId, { goal });
}

/** Apply an agent update only while the goal is active, inside the metadata write queue. */
export async function updateActivePersistentSessionGoal(
  directory: string,
  sessionId: string,
  update: (current: PersistentSessionGoal) => PersistentSessionGoal | undefined,
): Promise<{ updated: boolean; goal: PersistentSessionGoal | undefined }> {
  let goal: PersistentSessionGoal | undefined;
  const updated = await updateSessionMetadata(directory, sessionId, (metadata) => {
    goal = metadata.goal;
    if (goal?.status !== "active") return undefined;
    const next = update(goal);
    if (next === undefined) return undefined;
    if (!restorePersistentSessionGoal(next)) throw new Error("A valid session goal is required.");
    goal = next;
    return { goal: next };
  });
  return { updated, goal };
}

export async function readPersistentSessionTraceId(
  directory: string,
  sessionId: string,
): Promise<string> {
  return (await readSessionMetadataPath(sessionMetadataPath(directory, sessionId))).traceId
    ?? sessionId;
}

export async function writePersistentSessionTraceId(
  directory: string,
  sessionId: string,
  traceId: string,
): Promise<void> {
  const normalized = traceId.trim();
  if (!normalized || normalized.length > 200) {
    throw new Error("A trace id between 1 and 200 characters is required.");
  }
  await updateSessionMetadata(directory, sessionId, { traceId: normalized });
}

export async function readPersistentSessionMetadataBundle(
  directory: string,
  sessionId: string,
): Promise<{
  readonly title?: string;
  readonly model?: string;
  readonly mode: "default" | "plan" | "goal" | "learn";
  readonly goal?: PersistentSessionGoal;
  readonly traceId: string;
}> {
  const indexed = hasWorkspaceIndexDb(directory)
    ? getIndexedSession(directory, sessionId)
    : undefined;
  if (indexed) {
    let parsedGoal: PersistentSessionGoal | undefined;
    if (indexed.goal_json) {
      try {
        parsedGoal = JSON.parse(indexed.goal_json) as PersistentSessionGoal;
      } catch {
        parsedGoal = undefined;
      }
    }
    return {
      ...(indexed.title ? { title: indexed.title } : {}),
      ...(indexed.model ? { model: indexed.model } : {}),
      mode: indexed.mode === "plan" || indexed.mode === "goal" || indexed.mode === "learn" ? indexed.mode : "default",
      ...(parsedGoal === undefined ? {} : { goal: parsedGoal }),
      traceId: indexed.trace_id || sessionId,
    };
  }
  const metadata = await readSessionMetadataPath(sessionMetadataPath(directory, sessionId));
  return {
    ...(metadata.title ? { title: metadata.title } : {}),
    ...(metadata.model ? { model: metadata.model } : {}),
    mode: metadata.mode ?? "default",
    ...(metadata.goal === undefined ? {} : { goal: metadata.goal }),
    traceId: metadata.traceId ?? sessionId,
  };
}

export async function deletePersistentSession(
  directory: string,
  sessionId: string,
): Promise<boolean> {
  let deleted = false;
  for (const candidate of [sessionJsonlPath(directory, sessionId), sessionJsonPath(directory, sessionId)]) {
    try {
      await unlink(candidate);
      deleted = true;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }
  if (!deleted) return false;
  const resolvedDir = resolve(directory);
  const key = fileKey(sessionId);
  searchSessionCache.delete(`${resolvedDir}:${key}.jsonl`);
  searchSessionCache.delete(`${resolvedDir}:${key}.json`);
  if (hasWorkspaceIndexDb(directory)) deleteIndexedSession(directory, sessionId);
  await unlink(sessionMetadataPath(directory, sessionId)).catch(() => undefined);
  await unlink(sessionUsagePath(directory, sessionId)).catch(() => undefined);
  await deleteWorkspaceCheckpoints(directory, sessionId);
  await clearReadCoverage(sessionId, directory);
  await clearMemoryExtractionCursor(sessionId, directory);
  await deleteTurnHistory(directory, sessionId);
  await deleteCompactionSnapshot(directory, sessionId);
  await deleteChildContext(directory, sessionId);
  return true;
}

/** Returns the largest prefix length whose assistant tool calls all have matching tool outputs. */
export function balancedSessionTranscriptLength(messages: readonly Session["messages"][number][]): number {
  const pendingToolCalls = new Set<string>();
  let balancedCount = 0;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (message.role === "assistant" && message.toolCalls?.length) {
      for (const call of message.toolCalls) pendingToolCalls.add(call.id);
    } else if (message.role === "tool" && message.toolCallId) {
      pendingToolCalls.delete(message.toolCallId);
    }
    if (pendingToolCalls.size === 0) balancedCount = index + 1;
  }
  return balancedCount;
}

export interface BranchPersistentSessionOptions {
  readonly sessionId?: string;
  readonly title?: string;
  readonly mode?: "default" | "plan" | "goal" | "learn";
  readonly stripModeNotes?: boolean;
}

export async function branchPersistentSession(
  directory: string,
  source: Session,
  messageCount = source.messages.length,
  options?: BranchPersistentSessionOptions,
): Promise<Session> {
  if (!Number.isSafeInteger(messageCount) || messageCount < 0 || messageCount > source.messages.length) {
    throw new RangeError("A session branch message count must be within the source transcript.");
  }
  const now = new Date();
  const sliced = source.messages.slice(0, messageCount);
  const messages = options?.stripModeNotes
    ? sliced.filter((message) => !isSessionModeContextNote(message))
    : sliced;
  const branch: Session = {
    id: options?.sessionId ?? randomUUID(),
    createdAt: now,
    updatedAt: now,
    messages,
  };
  const root = resolve(directory);
  const target = sessionJsonlPath(root, branch.id);
  const temporary = `${target}.${randomUUID()}.tmp`;

  await mkdir(root, { recursive: true });
  try {
    await writeFile(temporary, serializeSessionJsonl(branch), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
  const customTitle = options?.title?.trim();
  if (customTitle) {
    await writePersistentSessionTitle(root, branch.id, customTitle.slice(0, 100));
  } else {
    const sourceTitle = await readPersistentSessionTitle(root, source.id);
    if (sourceTitle) {
      await writePersistentSessionTitle(root, branch.id, `${sourceTitle}（分支）`.slice(0, 100));
    }
  }
  const workflowProfile = await readPersistentWorkflowProfile(root, source.id);
  if (workflowProfile) await writePersistentWorkflowProfile(root, branch.id, workflowProfile);
  const model = await readPersistentSessionModel(root, source.id);
  if (model) await writePersistentSessionModel(root, branch.id, model);
  await writePersistentSessionMode(
    root,
    branch.id,
    options?.mode ?? await readPersistentSessionMode(root, source.id),
  );
  if (options?.mode === undefined || options.mode === "goal") {
    const goal = await readPersistentSessionGoal(root, source.id);
    if (goal) await writePersistentSessionGoal(root, branch.id, goal);
  }
  await writePersistentSessionTraceId(
    root,
    branch.id,
    await readPersistentSessionTraceId(root, source.id),
  );
  return branch;
}

function sessionMetadataPath(directory: string, sessionId: string): string {
  return join(resolve(directory), `${fileKey(sessionId)}.meta.json`);
}

function sessionUsagePath(directory: string, sessionId: string): string {
  return join(resolve(directory), `${fileKey(sessionId)}.usage.jsonl`);
}

class JsonSessionStore implements SessionStore {
  readonly #directory: string;
  readonly #tails = new Map<string, Promise<void>>();
  readonly #writeQueue = new AsyncKeyedWriteQueue();
  readonly #cache = new Map<string, Session>();
  readonly #cacheStat = new Map<string, { path: string; mtimeMs: number; size: number }>();
  readonly #jsonlInitialized = new Set<string>();
  // Call IDs in this set belong to tool calls currently executing in this
  // process. Recovery must leave them pending; a new process starts with an
  // empty set and correctly repairs calls interrupted by a restart.
  readonly #liveToolCalls = new Map<string, Set<string>>();

  constructor(directory: string) {
    this.#directory = resolve(directory);
  }

  async flush(sessionId?: string): Promise<void> {
    await this.#writeQueue.flush(sessionId);
  }

  async get(sessionId: string): Promise<Session | undefined> {
    const cached = this.#cache.get(sessionId);
    if (cached && this.#writeQueue.hasPending(sessionId)) {
      return cached;
    }
    const latest = await statLatestSessionFile(this.#directory, sessionId);
    if (!latest) {
      this.#cache.delete(sessionId);
      this.#cacheStat.delete(sessionId);
      this.#jsonlInitialized.delete(sessionId);
      return undefined;
    }
    const cachedStat = this.#cacheStat.get(sessionId);
    if (
      cached
      && cachedStat
      && cachedStat.path === latest.path
      && cachedStat.mtimeMs === latest.mtimeMs
      && cachedStat.size === latest.size
    ) {
      return cached;
    }
    const loaded = await readSessionById(
      this.#directory,
      sessionId,
      this.#liveToolCalls.get(sessionId),
      latest,
    );
    if (!loaded) return undefined;
    if (loaded.format === "jsonl") this.#jsonlInitialized.add(sessionId);
    else this.#jsonlInitialized.delete(sessionId);
    this.#cache.set(sessionId, loaded.session);
    this.#cacheStat.set(sessionId, { path: latest.path, mtimeMs: latest.mtimeMs, size: latest.size });
    return loaded.session;
  }

  async getOrCreate(sessionId: string): Promise<Session> {
    return this.#exclusive(sessionId, async () => {
      const existing = await this.get(sessionId);
      if (existing) return existing;
      const now = new Date();
      const session: Session = { id: sessionId, createdAt: now, updatedAt: now, messages: [] };
      this.#cache.set(sessionId, session);
      await this.#writeFullJsonl(session);
      return session;
    });
  }

  async append(sessionId: string, message: ConversationMessage): Promise<Session> {
    return this.#exclusive(sessionId, async () => {
      const current = await this.get(sessionId);
      const now = new Date();
      const storedMessage = {
        ...message,
        createdAt: message.createdAt ?? now.toISOString(),
      };
      const session: Session = {
        id: sessionId,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
        messages: [...(current?.messages ?? []), storedMessage],
        ...(current?.plan === undefined ? {} : { plan: current.plan }),
      };
      const addedLiveCalls = message.role === "assistant"
        ? (message.toolCalls ?? []).map((call) => call.id)
        : [];
      if (addedLiveCalls.length > 0) {
        const liveCalls = this.#liveToolCalls.get(sessionId) ?? new Set<string>();
        for (const callId of addedLiveCalls) liveCalls.add(callId);
        this.#liveToolCalls.set(sessionId, liveCalls);
      }
      this.#cache.set(sessionId, session);
      try {
        await this.#writeQueue.enqueue(sessionId, async () => {
          if (this.#jsonlInitialized.has(sessionId)) {
            const line = `${JSON.stringify({
              type: "message",
              updatedAt: now.toISOString(),
              message: storedMessage,
            })}\n`;
            await appendFile(this.#jsonlPath(sessionId), line, { encoding: "utf8", mode: 0o600 });
          } else {
            await this.#writeFullJsonl(session);
          }
        });
      } catch (error) {
        this.#cache.delete(sessionId);
        if (addedLiveCalls.length > 0) {
          const liveCalls = this.#liveToolCalls.get(sessionId);
          for (const callId of addedLiveCalls) liveCalls?.delete(callId);
          if (liveCalls?.size === 0) this.#liveToolCalls.delete(sessionId);
        }
        throw error;
      }
      if (message.role === "tool" && message.toolCallId) {
        const liveCalls = this.#liveToolCalls.get(sessionId);
        liveCalls?.delete(message.toolCallId);
        if (liveCalls?.size === 0) this.#liveToolCalls.delete(sessionId);
      }
      return session;
    });
  }

  async setPlan(sessionId: string, plan: SessionPlan | undefined): Promise<Session> {
    return this.#exclusive(sessionId, async () => {
      const current = await this.get(sessionId);
      const now = new Date();
      const session: Session = {
        id: sessionId,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
        messages: current?.messages ?? [],
        ...(plan === undefined ? {} : { plan }),
      };
      this.#cache.set(sessionId, session);
      await this.#writeQueue.enqueue(sessionId, async () => {
        if (this.#jsonlInitialized.has(sessionId)) {
          const line = `${JSON.stringify({
            type: "plan",
            updatedAt: now.toISOString(),
            plan: plan ?? null,
          })}\n`;
          await appendFile(this.#jsonlPath(sessionId), line, { encoding: "utf8", mode: 0o600 });
        } else {
          await this.#writeFullJsonl(session);
        }
      });
      return session;
    });
  }

  #jsonlPath(sessionId: string): string {
    return sessionJsonlPath(this.#directory, sessionId);
  }

  async #writeFullJsonl(session: Session): Promise<void> {
    await mkdir(this.#directory, { recursive: true });
    const target = this.#jsonlPath(session.id);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, serializeSessionJsonl(session), { encoding: "utf8", mode: 0o600 });
      await rename(temporary, target);
      this.#jsonlInitialized.add(session.id);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  async #exclusive<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(sessionId) ?? Promise.resolve();
    let release = (): void => {};
    const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
    const tail = previous.then(() => gate);
    this.#tails.set(sessionId, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#tails.get(sessionId) === tail) this.#tails.delete(sessionId);
    }
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export const persistentSessions = definePlugin<SessionConfig>({
  name: "@vibeharness/agent.sessions",
  version: "0.1.0",
  configSchema,
  provides: [SessionStoreToken, SessionDirectoryToken],
}, (context) => {
  const directory = resolve(context.config.directory ?? defaultDirectory());
  context.provide(SessionStoreToken, new JsonSessionStore(directory));
  context.provide(SessionDirectoryToken, directory);
});
