import {
  createServiceToken,
  definePlugin,
  SessionStoreToken,
  type ConversationMessage,
  type Session,
  type SessionStore,
  type ServiceToken,
} from "@vibeharness/sdk";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { deleteWorkspaceCheckpoints } from "../Checkpoints/checkpoints.js";
import { clearMemoryExtractionCursor } from "../Memory/memoryExtraction.js";
import { clearReadCoverage } from "../ReadState/readCoverage.js";
import { deleteTurnHistory } from "../Turns/turnJournal.js";
import { deleteCompactionSnapshot } from "../Window/compactionState.js";
import { estimateConversationTokens } from "../Window/tokenBudget.js";
import { deleteChildContext } from "../../subagents/Contexts/childContextStore.js";

const configSchema = z.object({ directory: z.string().min(1).optional() });
type SessionConfig = z.infer<typeof configSchema>;

export const SessionDirectoryToken: ServiceToken<string> = createServiceToken(
  "vibeharness.agent.session-directory",
);

function defaultDirectory(): string {
  const dataRoot = process.env.XDG_DATA_HOME
    ?? process.env.LOCALAPPDATA
    ?? join(homedir(), ".local", "share");
  const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd());
  const applicationRoot = process.env.VIBEHARNESS_PROJECT_ROOT
    ? resolve(process.env.VIBEHARNESS_PROJECT_ROOT)
    : undefined;
  if (applicationRoot === workspace) {
    return join(dataRoot, "VibeHarness", "sessions");
  }

  const identity = process.platform === "win32" ? workspace.toLocaleLowerCase() : workspace;
  const workspaceKey = createHash("sha256").update(identity).digest("hex").slice(0, 24);
  return join(dataRoot, "VibeHarness", "workspaces", workspaceKey, "sessions");
}

function fileKey(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

export function recoverSessionMessages(
  messages: readonly ConversationMessage[],
): readonly ConversationMessage[] {
  const callIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) callIds.add(call.id);
  }

  const results = new Map<string, { readonly index: number; readonly message: ConversationMessage }>();
  const orphanResults = new Set<number>();
  for (const [index, message] of messages.entries()) {
    if (message.role !== "tool") continue;
    if (!message.toolCallId || !callIds.has(message.toolCallId) || results.has(message.toolCallId)) {
      orphanResults.add(index);
      continue;
    }
    results.set(message.toolCallId, { index, message });
  }

  const consumedResults = new Set<number>();
  const recovered: ConversationMessage[] = [];
  for (const [index, message] of messages.entries()) {
    if (consumedResults.has(index)) continue;
    if (orphanResults.has(index)) {
      recovered.push({
        role: "assistant",
        content: `[Recovered orphaned tool result from '${message.name ?? "unknown"}']\n${message.content}`,
        ...(message.createdAt === undefined ? {} : { createdAt: message.createdAt }),
      });
      continue;
    }

    recovered.push(message);
    if (message.role !== "assistant" || !message.toolCalls?.length) continue;
    for (const call of message.toolCalls) {
      const result = results.get(call.id);
      if (result) {
        consumedResults.add(result.index);
        recovered.push(result.message);
      } else {
        recovered.push({
          role: "tool",
          name: call.name,
          toolCallId: call.id,
          content: "Tool call not executed: the app restarted before it completed.",
          isError: true,
          ...(message.createdAt === undefined ? {} : { createdAt: message.createdAt }),
        });
      }
    }
  }
  return recovered;
}

function restoreSession(value: unknown, sessionId: string): Session {
  if (typeof value !== "object" || value === null || !Array.isArray((value as { messages?: unknown }).messages)) {
    throw new Error(`Session file for '${sessionId}' is malformed.`);
  }
  const record = value as { id?: unknown; createdAt?: unknown; updatedAt?: unknown; messages: unknown[] };
  if (record.id !== sessionId || typeof record.createdAt !== "string" || typeof record.updatedAt !== "string") {
    throw new Error(`Session file for '${sessionId}' has invalid metadata.`);
  }
  return {
    id: sessionId,
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    messages: recoverSessionMessages(record.messages as ConversationMessage[]),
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

  const sessionFiles = files.filter((file) => /^[a-f0-9]{64}\.json$/.test(file));
  const sessions = await mapWithConcurrency(sessionFiles, 6, async (file) => {
    try {
      const value: unknown = JSON.parse(await readFile(join(directory, file), "utf8"));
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
}

export interface PersistentSessionUsage {
  readonly timestamp: string;
  readonly source: "chat" | "web_search" | "tool" | "compaction" | "learning";
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly contextWindow?: number;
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
  readonly cacheReported: boolean;
  readonly calls: number;
  readonly bySource: Readonly<Record<PersistentSessionUsage["source"], {
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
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
): PersistentSessionContextUsage {
  const anchorMessageCount = latestChat?.messageCount;
  const modelMatches = latestChat !== undefined
    && (selectedModel === undefined || latestChat.model === selectedModel);
  const totalPromptTokens = latestChat === undefined
    ? undefined
    : latestChat.inputTokens
      + (latestChat.cacheReadTokens ?? 0)
      + (latestChat.cacheWriteTokens ?? 0);
  const anchorMatches = latestChat !== undefined
    && totalPromptTokens !== undefined
    && anchorMessageCount !== undefined
    && latestChat.messagePrefixHash !== undefined
    && anchorMessageCount <= messages.length
    && modelMatches
    && createSessionUsageAnchor(messages.slice(0, anchorMessageCount)).messagePrefixHash
      === latestChat.messagePrefixHash;

  if (anchorMatches && latestChat && totalPromptTokens !== undefined) {
    return {
      usedTokens: totalPromptTokens
        + estimateConversationTokens(messages.slice(anchorMessageCount)),
      source: "usage",
      ...(latestChat.contextWindow === undefined
        ? {}
        : { contextWindow: latestChat.contextWindow }),
      latestRequestAt: latestChat.timestamp,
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
      cacheReported: false,
      requests: 0,
      recentSpeed: [] as number[],
    },
  };
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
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
    }
    cacheWriteTokens += entry.cacheWriteTokens ?? 0;
  }

  const latestChatAnchor = [...entries].reverse()
    .find((entry) => entry.source === "chat");
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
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
    ...(options.messages === undefined
      ? {}
      : {
          contextUsage: estimatePersistentSessionContextUsage(
            options.messages,
            latestChatAnchor,
            options.selectedModel,
          ),
        }),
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
    && (entry.messageCount === undefined
      || (Number.isSafeInteger(entry.messageCount) && entry.messageCount >= 0))
    && (entry.messagePrefixHash === undefined
      || /^[a-f0-9]{64}$/.test(entry.messagePrefixHash))
    && (entry.requests === undefined
      || (Number.isSafeInteger(entry.requests) && entry.requests >= 0))
    && (entry.tokensPerSecond === undefined
      || (Number.isFinite(entry.tokensPerSecond) && entry.tokensPerSecond > 0));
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
    };
    return {
      ...(typeof record.title === "string" && record.title.trim()
        ? { title: record.title.trim() }
        : {}),
      ...(typeof record.workflowProfile === "string" && record.workflowProfile.trim()
        ? { workflowProfile: record.workflowProfile.trim() }
        : {}),
      ...(typeof record.model === "string" && record.model.trim()
        ? { model: record.model.trim() }
        : {}),
      ...(typeof record.traceId === "string" && record.traceId.trim()
        ? { traceId: record.traceId.trim() }
        : {}),
    };
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw error;
  }
}

async function updateSessionMetadata(
  directory: string,
  sessionId: string,
  patch: Partial<PersistentSessionMetadata>,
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
    const next = { ...current, ...patch };
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(next), {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporary, target);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
    return true;
  } finally {
    release();
    if (metadataWrites.get(target) === tail) metadataWrites.delete(target);
  }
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

  const sessions = await listPersistentSessions(directory);
  const searchable: SearchSession[] = await mapWithConcurrency(
    sessions.filter((session) => !session.id.startsWith("subagent-")
      && session.id !== searchOptions.excludeSessionId),
    6,
    async (session) => {
      const customTitle = await readPersistentSessionTitle(directory, session.id);
      const fallbackTitle = session.messages.find((message) => message.role === "user")?.content;
      const title = customTitle
        ?? (flattenSearchText(fallbackTitle ?? "").slice(0, 60) || "新对话");
      return {
        session,
        title,
        documents: documentsForSession(session),
        ...(customTitle === undefined ? {} : { titleText: flattenSearchText(customTitle) }),
      };
    },
  );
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
  return updateSessionMetadata(
    directory,
    sessionId,
    { title: title.trim() },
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

export async function deletePersistentSession(
  directory: string,
  sessionId: string,
): Promise<boolean> {
  try {
    await unlink(join(resolve(directory), `${fileKey(sessionId)}.json`));
    await unlink(sessionMetadataPath(directory, sessionId)).catch(() => undefined);
    await unlink(sessionUsagePath(directory, sessionId)).catch(() => undefined);
    await deleteWorkspaceCheckpoints(directory, sessionId);
    await clearReadCoverage(sessionId, directory);
    await clearMemoryExtractionCursor(sessionId, directory);
    await deleteTurnHistory(directory, sessionId);
    await deleteCompactionSnapshot(directory, sessionId);
    await deleteChildContext(directory, sessionId);
    return true;
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

export async function branchPersistentSession(
  directory: string,
  source: Session,
): Promise<Session> {
  const now = new Date();
  const branch: Session = {
    id: randomUUID(),
    createdAt: now,
    updatedAt: now,
    messages: [...source.messages],
  };
  const root = resolve(directory);
  const target = join(root, `${fileKey(branch.id)}.json`);
  const temporary = `${target}.${randomUUID()}.tmp`;

  await mkdir(root, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(branch), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
  const sourceTitle = await readPersistentSessionTitle(root, source.id);
  if (sourceTitle) {
    await writePersistentSessionTitle(root, branch.id, `${sourceTitle}（分支）`.slice(0, 100));
  }
  const workflowProfile = await readPersistentWorkflowProfile(root, source.id);
  if (workflowProfile) await writePersistentWorkflowProfile(root, branch.id, workflowProfile);
  const model = await readPersistentSessionModel(root, source.id);
  if (model) await writePersistentSessionModel(root, branch.id, model);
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

  constructor(directory: string) {
    this.#directory = resolve(directory);
  }

  async get(sessionId: string): Promise<Session | undefined> {
    try {
      const json = await readFile(this.#path(sessionId), "utf8");
      return restoreSession(JSON.parse(json) as unknown, sessionId);
    } catch (error) {
      if (isMissingFile(error)) return undefined;
      throw error;
    }
  }

  async getOrCreate(sessionId: string): Promise<Session> {
    return this.#exclusive(sessionId, async () => {
      const existing = await this.get(sessionId);
      if (existing) return existing;
      const now = new Date();
      const session: Session = { id: sessionId, createdAt: now, updatedAt: now, messages: [] };
      await this.#write(session);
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
      };
      await this.#write(session);
      return session;
    });
  }

  #path(sessionId: string): string {
    return join(this.#directory, `${fileKey(sessionId)}.json`);
  }

  async #write(session: Session): Promise<void> {
    await mkdir(this.#directory, { recursive: true });
    const target = this.#path(session.id);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(session), { encoding: "utf8", mode: 0o600 });
      await rename(temporary, target);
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
