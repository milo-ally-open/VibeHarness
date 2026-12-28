import {
  createServiceToken,
  definePlugin,
  type ConversationMessage,
  type ModelProvider,
  type ServiceToken,
} from "@vibeharness/sdk";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { writeJsonAtomic } from "../Persistence/persistence.js";
import { appendMemoryActivity } from "./memoryActivity.js";
import { z } from "zod";
import {
  isMemoryType,
  isValidMemoryName,
  listMemories,
  resolveMemoryDirectory,
  saveMemory,
  type MemoryScope,
  type MemoryType,
} from "./memory.js";
import { MemorySettingsServiceToken } from "./memorySettings.js";

const TRANSCRIPT_TOKEN_LIMIT = 8_000;
const MIN_EXTRACTION_TOKENS = 4_000;
const EXTRACTION_TURN_INTERVAL = 3;
const MAX_OPERATIONS = 8;
const MAX_USER_CHARS = 4_000;
const MAX_ASSISTANT_CHARS = 2_000;
const MAX_TOOL_ARGS_CHARS = 200;
const MAX_TOOL_RESULT_CHARS = 300;
const MAX_DESCRIPTION_CHARS = 200;
const MAX_CONTENT_CHARS = 4_000;
const EXTRACTION_OUTPUT_TOKENS = 2_500;
const EXTRACTION_RETRY_OUTPUT_TOKENS = 8_000;

export type MemoryOperation =
  | {
      readonly op: "write";
      readonly scope: MemoryScope;
      readonly name: string;
      readonly description: string;
      readonly content: string;
      readonly type?: MemoryType;
    }
  | { readonly op: "delete"; readonly scope: MemoryScope; readonly name: string };

export interface MemoryExtractionResult {
  readonly written: readonly string[];
  readonly updated: readonly string[];
  readonly deleted: readonly string[];
}

export interface MemoryExtractionInput {
  readonly sessionId: string;
  readonly messages: readonly ConversationMessage[];
  readonly storageDirectory?: string;
  readonly model?: string;
  readonly provider: ModelProvider;
  readonly signal?: AbortSignal;
}

export interface MemoryExtractionService {
  afterTurn(input: MemoryExtractionInput): Promise<string | undefined>;
}

export const MemoryExtractionServiceToken: ServiceToken<MemoryExtractionService> =
  createServiceToken("vibeharness.agent.memory-extraction");

const SYSTEM_PROMPT = [
  "You extract durable memory for a coding Agent from a conversation excerpt.",
  'Reply with only JSON: {"ops":[...]}. Do not include prose or code fences.',
  'A write op is {"op":"write","scope":"user"|"project","name":"kebab-case","type":"user"|"feedback"|"project"|"reference","description":"one line","content":"self-contained fact"}.',
  "Return write operations only. Deleting saved memory requires an explicit memory_delete tool call by the Agent.",
  "Use {\"ops\":[]} when there is nothing useful to save. Save user preferences and corrections, durable project decisions, and useful external references.",
  "Do not save secrets, code structure, file paths, debugging recipes, repository facts, or ephemeral task details.",
  "Update an existing entry with the same name instead of creating a duplicate. User scope applies across workspaces; project scope only applies to this workspace.",
].join("\n");

const configSchema = z.object({
  workspaceRoot: z.string().min(1).optional(),
  homeDirectory: z.string().min(1).optional(),
});

const CURSOR_VERSION = 2;
const MAX_CACHED_CURSORS = 128;

interface MemoryExtractionCursor {
  readonly index: number;
  readonly pendingTurns: number;
  readonly prefixHash: string;
  readonly observedIndex: number;
  readonly observedHash: string;
}

type MemoryExtractionCursorCache = Map<string, MemoryExtractionCursor>;

function cursorKey(sessionId: string, storageDirectory?: string): string {
  return storageDirectory
    ? `${resolve(storageDirectory)}\u0000${sessionId}`
    : sessionId;
}

function cursorPath(storageDirectory: string, sessionId: string): string {
  const key = createHash("sha256").update(sessionId).digest("hex");
  return join(resolve(storageDirectory), `${key}.memory-extraction.json`);
}

export async function clearMemoryExtractionCursor(
  sessionId: string,
  storageDirectory?: string,
): Promise<void> {
  if (storageDirectory) {
    await unlink(cursorPath(storageDirectory, sessionId)).catch(() => undefined);
  }
}

function prefixHash(messages: readonly ConversationMessage[], index: number): string {
  return createHash("sha256")
    .update(JSON.stringify(messages.slice(0, index)))
    .digest("hex");
}

function cursorMatchesMessages(
  cursor: MemoryExtractionCursor,
  messages: readonly ConversationMessage[],
): boolean {
  return cursor.index <= messages.length
    && cursor.prefixHash === prefixHash(messages, cursor.index);
}

function cursorObservationsMatch(
  cursor: MemoryExtractionCursor,
  messages: readonly ConversationMessage[],
): boolean {
  return cursorMatchesMessages(cursor, messages)
    && cursor.observedIndex <= messages.length
    && cursor.observedHash === prefixHash(messages, cursor.observedIndex);
}

function emptyCursor(messages: readonly ConversationMessage[]): MemoryExtractionCursor {
  const initialHash = prefixHash(messages, 0);
  return {
    index: 0,
    pendingTurns: 0,
    prefixHash: initialHash,
    observedIndex: 0,
    observedHash: initialHash,
  };
}

async function loadCursor(
  cache: MemoryExtractionCursorCache,
  key: string,
  sessionId: string,
  messages: readonly ConversationMessage[],
  storageDirectory?: string,
): Promise<MemoryExtractionCursor> {
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cursorObservationsMatch(cached, messages)
      ? cached
      : emptyCursor(messages);
  }

  if (!storageDirectory) {
    return emptyCursor(messages);
  }

  try {
    const parsed: unknown = JSON.parse(await readFile(
      cursorPath(storageDirectory, sessionId),
      "utf8",
    ));
    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as Partial<MemoryExtractionCursor> & { version?: unknown };
      if (record.version === CURSOR_VERSION
        && Number.isSafeInteger(record.index)
        && (record.index ?? -1) >= 0
        && Number.isSafeInteger(record.pendingTurns)
        && (record.pendingTurns ?? -1) >= 0
        && typeof record.prefixHash === "string"
        && Number.isSafeInteger(record.observedIndex)
        && (record.observedIndex ?? -1) >= 0
        && typeof record.observedHash === "string") {
        const restored: MemoryExtractionCursor = {
          index: record.index!,
          pendingTurns: record.pendingTurns!,
          prefixHash: record.prefixHash,
          observedIndex: record.observedIndex!,
          observedHash: record.observedHash,
        };
        const cursor = cursorObservationsMatch(restored, messages)
          ? restored
          : emptyCursor(messages);
        cacheCursor(cache, key, cursor);
        return cursor;
      }
    }
  } catch {
    // A missing or malformed cursor safely starts a new extraction interval.
  }

  return emptyCursor(messages);
}

function cacheCursor(
  cache: MemoryExtractionCursorCache,
  key: string,
  cursor: MemoryExtractionCursor,
): void {
  cache.delete(key);
  cache.set(key, cursor);
  while (cache.size > MAX_CACHED_CURSORS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

async function saveCursor(
  cache: MemoryExtractionCursorCache,
  key: string,
  sessionId: string,
  cursor: MemoryExtractionCursor,
  storageDirectory?: string,
): Promise<void> {
  cacheCursor(cache, key, cursor);
  if (!storageDirectory) return;

  const directory = resolve(storageDirectory);
  const target = cursorPath(directory, sessionId);
  await writeJsonAtomic(target, { version: CURSOR_VERSION, ...cursor }, { mode: 0o600 });
}

function estimateTokens(text: string): number {
  let cjk = 0;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if ((code >= 0x2e80 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff)) cjk += 1;
  }
  return cjk + Math.ceil((text.length - cjk) / 4);
}

function clip(value: string, limit: number): string {
  const text = value.trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function isSyntheticUserMessage(text: string): boolean {
  const normalized = text.trim();
  return normalized.startsWith("[memory]") || normalized.startsWith("[workflow]");
}

function toolCallLabel(call: NonNullable<ConversationMessage["toolCalls"]>[number]): string {
  const serialized = typeof call.arguments === "string"
    ? call.arguments
    : JSON.stringify(call.arguments ?? null);
  const args = clip(serialized, MAX_TOOL_ARGS_CHARS);
  return args ? `${call.name}(${args})` : `${call.name}()`;
}

export function serializeMemoryTranscript(messages: readonly ConversationMessage[]): string {
  const blocks: string[] = [];
  let usedTokens = 0;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const lines: string[] = [];

    if (message.role === "user") {
      if (!message.content.trim() || isSyntheticUserMessage(message.content)) continue;
      lines.push(`USER: ${clip(message.content, MAX_USER_CHARS)}`);
    } else if (message.role === "assistant") {
      if (message.content.trim()) lines.push(`ASSISTANT: ${clip(message.content, MAX_ASSISTANT_CHARS)}`);
      for (const call of message.toolCalls ?? []) lines.push(`- called ${toolCallLabel(call)}`);
      if (!lines.length) continue;
    } else if (message.role === "tool") {
      lines.push(`- result(${message.name ?? "tool"}): ${clip(message.content, MAX_TOOL_RESULT_CHARS)}`);
    } else {
      continue;
    }

    const block = lines.join("\n");
    const blockTokens = estimateTokens(block);
    if (usedTokens + blockTokens > TRANSCRIPT_TOKEN_LIMIT) break;
    blocks.unshift(block);
    usedTokens += blockTokens + 2;
  }

  return blocks.join("\n\n");
}

export function cleanMemoryOperations(raw: string): MemoryOperation[] {
  let text = raw.trim().replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "").trim();
  const fenced = /^```[ \t]*(?:json)?[ \t]*\n?([\s\S]*?)\n?```$/i.exec(text);
  if (fenced) text = fenced[1]!.trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }

  const candidates = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { ops?: unknown }).ops)
      ? (parsed as { ops: unknown[] }).ops
      : [];
  const operations: MemoryOperation[] = [];

  for (const candidate of candidates) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const record = candidate as Record<string, unknown>;
    const scope = record.scope === "user" || record.scope === "project" ? record.scope : undefined;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!scope || !isValidMemoryName(name)) continue;

    if (record.op === "delete") {
      operations.push({ op: "delete", scope, name });
    } else if (record.op === "write") {
      const content = typeof record.content === "string" ? clip(record.content, MAX_CONTENT_CHARS) : "";
      if (!content) continue;
      const description = typeof record.description === "string"
        ? clip(record.description, MAX_DESCRIPTION_CHARS)
        : "";
      const type = isMemoryType(record.type) ? record.type : undefined;
      operations.push({
        op: "write",
        scope,
        name,
        description: description || name,
        content,
        ...(type ? { type } : {}),
      });
    }

    if (operations.length >= MAX_OPERATIONS) break;
  }

  return operations;
}

export function shouldExtractMemory(input: {
  readonly pendingTurns: number;
  readonly transcriptTokens: number;
}): boolean {
  return input.pendingTurns >= EXTRACTION_TURN_INTERVAL
    || input.transcriptTokens >= MIN_EXTRACTION_TOKENS;
}

function hasNewUserMessage(messages: readonly ConversationMessage[], cursor: number): boolean {
  return messages.slice(cursor).some((message) =>
    message.role === "user" && message.content.trim() && !isSyntheticUserMessage(message.content));
}

function wroteMemoryDirectly(messages: readonly ConversationMessage[], cursor: number): boolean {
  return messages.slice(cursor).some((message) =>
    message.role === "assistant"
    && (message.toolCalls ?? []).some((call) => call.name === "memory_write" || call.name === "memory_delete"));
}

function manifestPrompt(entries: readonly { scope: MemoryScope; name: string; description: string }[], transcript: string): string {
  const existing = entries.length
    ? entries.map((entry) => `- [${entry.scope}] ${entry.name}${entry.description ? ` — ${entry.description}` : ""}`).join("\n")
    : "none yet";
  return [
    `Today's date: ${new Date().toISOString().slice(0, 10)}`,
    `Existing memory entries (update instead of duplicating):\n${existing}`,
    `Conversation since the last extraction:\n\n${transcript}`,
  ].join("\n\n");
}

async function collectMemoryManifest(workspace: string, home: string) {
  const entries: { scope: MemoryScope; name: string; description: string }[] = [];
  for (const scope of ["user", "project"] as const) {
    const directory = await resolveMemoryDirectory(scope, workspace, home);
    if (!directory) continue;
    for (const entry of await listMemories(directory).catch(() => [])) {
      entries.push({ scope, name: entry.name, description: entry.description });
    }
  }
  return entries;
}

async function applyMemoryOperations(
  operations: readonly MemoryOperation[],
  workspace: string,
  home: string,
): Promise<MemoryExtractionResult> {
  const result = { written: [] as string[], updated: [] as string[], deleted: [] as string[] };
  for (const operation of operations) {
    try {
      const directory = await resolveMemoryDirectory(operation.scope, workspace, home, operation.op === "write");
      if (!directory) continue;
      if (operation.op !== "write") continue;
      const saved = await saveMemory(directory, operation.name, {
        description: operation.description,
        content: operation.content,
        ...(operation.type ? { type: operation.type } : {}),
      });
      (saved.existed ? result.updated : result.written).push(`${operation.name} (${operation.scope})`);
      await appendMemoryActivity(workspace, {
        at: new Date().toISOString(),
        scope: operation.scope,
        name: operation.name,
        action: saved.existed ? "updated" : "written",
      }).catch(() => undefined);
    } catch {
      // Background memory failures must not break a completed user turn.
    }
  }
  return result;
}

function formatMemoryNotice(result: MemoryExtractionResult): string | undefined {
  const changes = [
    result.written.length ? `wrote ${result.written.join(", ")}` : "",
    result.updated.length ? `updated ${result.updated.join(", ")}` : "",
    result.deleted.length ? `deleted ${result.deleted.join(", ")}` : "",
  ].filter(Boolean);
  if (!changes.length) return undefined;
  return [
    `[memory] Background extraction changed memory: ${changes.join("; ")}.`,
    "Use memory_read(scope, name) for current contents. Do not narrate this notice to the user.",
  ].join(" ");
}

async function generateOperations(input: MemoryExtractionInput, transcript: string, workspace: string, home: string) {
  const entries = await collectMemoryManifest(workspace, home);
  const attempts = [
    { maxOutputTokens: EXTRACTION_OUTPUT_TOKENS, retry: false },
    { maxOutputTokens: EXTRACTION_RETRY_OUTPUT_TOKENS, retry: true },
  ] as const;

  for (const attempt of attempts) {
    let response = "";
    let stopReason: string | undefined;
    for await (const event of input.provider.generate({
      ...(input.model ? { model: input.model } : {}),
      maxOutputTokens: attempt.maxOutputTokens,
      instructions: attempt.retry
        ? `${SYSTEM_PROMPT}\n\nIMPORTANT: reply with the JSON object only. Do not think out loud, explain, or use code fences.`
        : SYSTEM_PROMPT,
      messages: [{ role: "user", content: manifestPrompt(entries, transcript) }],
      tools: [],
      metadata: { purpose: "memory-extraction" },
    }, input.signal ? { signal: input.signal } : undefined)) {
      if (event.type === "text_delta") response += event.text;
      else if (event.type === "done") stopReason = event.stopReason ?? "end_turn";
      else if (event.type === "error") throw event.error;
    }
    if (!stopReason) throw new Error("Memory extraction model stream ended without a completion event.");

    const operations = cleanMemoryOperations(response);
    if (stopReason !== "max_tokens" || operations.length > 0 || attempt.retry) {
      return operations;
    }
  }

  return [];
}

export const memoryExtraction = definePlugin({
  name: "@vibeharness/agent.memory-extraction",
  version: "0.1.0",
  configSchema,
  optionalInject: [MemorySettingsServiceToken],
  provides: [MemoryExtractionServiceToken],
}, (context) => {
  const workspace = context.config.workspaceRoot
    ?? process.env.VIBEHARNESS_WORKSPACE_ROOT
    ?? process.cwd();
  const home = context.config.homeDirectory ?? (process.env.VIBEHARNESS_HOME?.trim() || homedir());
  const cursors: MemoryExtractionCursorCache = new Map();

  context.provide(MemoryExtractionServiceToken, {
    async afterTurn(input) {
      if (input.signal?.aborted) return undefined;
      const settingsService = context.has(MemorySettingsServiceToken)
        ? context.get(MemorySettingsServiceToken)
        : undefined;
      const settings = settingsService?.getSettings();
      const key = cursorKey(input.sessionId, input.storageDirectory);
      const state = await loadCursor(
        cursors,
        key,
        input.sessionId,
        input.messages,
        input.storageDirectory,
      );
      const persist = async (index: number, pendingTurns: number): Promise<void> => {
        try {
          await saveCursor(cursors, key, input.sessionId, {
            index,
            pendingTurns,
            prefixHash: prefixHash(input.messages, index),
            observedIndex: input.messages.length,
            observedHash: prefixHash(input.messages, input.messages.length),
          }, input.storageDirectory);
        } catch {
          // Cursor persistence is best-effort and must not break a completed user turn.
        }
      };
      if (settings?.enabled === false || settings?.autoExtract === false) {
        await persist(input.messages.length, 0);
        return undefined;
      }
      if (!hasNewUserMessage(input.messages, state.observedIndex)) {
        await persist(state.index, state.pendingTurns);
        return undefined;
      }
      if (wroteMemoryDirectly(input.messages, state.index)) {
        await persist(input.messages.length, 0);
        return undefined;
      }

      const pendingTurns = state.pendingTurns + 1;
      const increment = input.messages.slice(state.index);
      const transcript = serializeMemoryTranscript(increment);
      if (!shouldExtractMemory({
        pendingTurns,
        transcriptTokens: estimateTokens(transcript),
      })) {
        await persist(state.index, pendingTurns);
        return undefined;
      }

      try {
        const operations = await generateOperations(input, transcript, workspace, home);
        const latestSettings = settingsService?.getSettings();
        if (latestSettings?.enabled === false || latestSettings?.autoExtract === false) {
          await persist(input.messages.length, 0);
          return undefined;
        }
        const result = await applyMemoryOperations(operations, workspace, home);
        await persist(input.messages.length, 0);
        return formatMemoryNotice(result);
      } catch {
        await persist(state.index, pendingTurns);
        return undefined;
      }
    },
  });
});
