import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationMessage } from "@vibeharness/sdk";
import { isSessionModeContextNote } from "../Sessions/sessionModeContext.js";

const VERSION = 1;
const MESSAGE_ROLES = new Set(["system", "developer", "user", "assistant", "tool"]);

export interface CompactionSnapshot {
  readonly sourceMessageCount: number;
  readonly sourceDigest: string;
  readonly providerId: string;
  readonly model?: string;
  readonly providerBound: boolean;
  readonly providerReplayIdentity?: string;
  readonly messages: readonly ConversationMessage[];
  readonly updatedAt: string;
}

function snapshotPath(directory: string, sessionId: string): string {
  const key = createHash("sha256").update(sessionId).digest("hex");
  return join(directory, `${key}.context.compaction.json`);
}

export function digestMessages(messages: readonly ConversationMessage[]): string {
  return createHash("sha256").update(JSON.stringify(messages)).digest("hex");
}

export function isProviderBound(messages: readonly ConversationMessage[]): boolean {
  return messages.some((message) => message.metadata !== undefined && !isSessionModeContextNote(message));
}

function isConversationMessage(value: unknown): value is ConversationMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  return MESSAGE_ROLES.has(String(message.role))
    && typeof message.content === "string"
    && (message.name === undefined || typeof message.name === "string")
    && (message.toolCallId === undefined || typeof message.toolCallId === "string")
    && (message.isError === undefined || typeof message.isError === "boolean")
    && (message.toolCalls === undefined
      || (Array.isArray(message.toolCalls) && message.toolCalls.every((call) =>
        typeof call === "object"
        && call !== null
        && typeof (call as Record<string, unknown>).id === "string"
        && typeof (call as Record<string, unknown>).name === "string")))
    && (message.metadata === undefined
      || (typeof message.metadata === "object" && message.metadata !== null
        && !Array.isArray(message.metadata)));
}

export function projectCompactedMessages(
  snapshot: CompactionSnapshot,
  sessionMessages: readonly ConversationMessage[],
  providerId: string,
  model: string | undefined,
  providerReplayIdentity?: string,
): readonly ConversationMessage[] | undefined {
  if (snapshot.sourceMessageCount > sessionMessages.length) return undefined;
  const sourcePrefix = sessionMessages.slice(0, snapshot.sourceMessageCount);
  if (digestMessages(sourcePrefix) !== snapshot.sourceDigest) return undefined;
  if (snapshot.providerBound
    && (snapshot.providerId !== providerId
      || snapshot.model !== model
      || !providerReplayIdentity
      || snapshot.providerReplayIdentity !== providerReplayIdentity)) return undefined;

  return [
    ...snapshot.messages,
    ...sessionMessages.slice(snapshot.sourceMessageCount),
  ];
}

export async function readCompactionSnapshot(
  directory: string,
  sessionId: string,
): Promise<CompactionSnapshot | undefined> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(snapshotPath(directory, sessionId), "utf8"));
  } catch (error) {
    if (isMissingFile(error) || error instanceof SyntaxError) return undefined;
    throw error;
  }

  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.version !== VERSION
    || !Number.isSafeInteger(record.sourceMessageCount)
    || (record.sourceMessageCount as number) < 1
    || typeof record.sourceDigest !== "string"
    || !/^[a-f0-9]{64}$/.test(record.sourceDigest)
    || typeof record.providerId !== "string"
    || !record.providerId.trim()
    || (record.model !== undefined && typeof record.model !== "string")
    || typeof record.providerBound !== "boolean"
    || (record.providerReplayIdentity !== undefined
      && (typeof record.providerReplayIdentity !== "string"
        || !record.providerReplayIdentity.trim()))
    || !Array.isArray(record.messages)
    || !record.messages.every(isConversationMessage)
    || typeof record.updatedAt !== "string"
    || !Number.isFinite(Date.parse(record.updatedAt))) return undefined;

  return {
    sourceMessageCount: record.sourceMessageCount as number,
    sourceDigest: record.sourceDigest,
    providerId: record.providerId,
    ...(typeof record.model === "string" ? { model: record.model } : {}),
    providerBound: record.providerBound,
    ...(typeof record.providerReplayIdentity === "string"
      ? { providerReplayIdentity: record.providerReplayIdentity }
      : {}),
    messages: record.messages as ConversationMessage[],
    updatedAt: record.updatedAt,
  };
}

export async function writeCompactionSnapshot(
  directory: string,
  sessionId: string,
  input: Omit<CompactionSnapshot, "updatedAt">,
): Promise<void> {
  if (!input.sourceMessageCount || input.sourceMessageCount < 1) {
    throw new Error("A compaction snapshot needs at least one source message.");
  }
  if (!input.providerId.trim()) throw new Error("A provider id is required.");

  const target = snapshotPath(directory, sessionId);
  const temporary = `${target}.${randomUUID()}.tmp`;
  const value = { version: VERSION, ...input, updatedAt: new Date().toISOString() };
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function deleteCompactionSnapshot(
  directory: string,
  sessionId: string,
): Promise<void> {
  await unlink(snapshotPath(directory, sessionId)).catch((error: unknown) => {
    if (!isMissingFile(error)) throw error;
  });
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === "ENOENT";
}
