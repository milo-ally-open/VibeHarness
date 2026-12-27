import { appendFile, mkdir, readFile, readdir, truncate, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createHash } from "node:crypto";

export type TurnJournalStatus =
  | "completed"
  | "aborted"
  | "error"
  | "interrupted"
  | "budget_exhausted";

export type CompactionJournalStatus = "completed" | "failed" | "interrupted";
export type CompactionMode = "provider" | "summary";
export type SessionTurnMode = "default" | "plan" | "goal" | "learn";

export interface CompactionRecord {
  readonly id: string;
  readonly startedAt: string;
  readonly providerId: string;
  readonly model?: string;
  readonly status?: CompactionJournalStatus;
  readonly mode?: CompactionMode;
  readonly endedAt?: string;
  readonly error?: string;
}

export type ApprovalResolutionReason = "user" | "timeout" | "cancelled" | "interrupted" | "error";

export interface TurnApprovalRecord {
  readonly approvalId: string;
  readonly tool: string;
  readonly requestedAt: string;
  readonly approved?: boolean;
  readonly resolvedAt?: string;
  readonly reason?: ApprovalResolutionReason;
}

export interface TurnRecord {
  readonly runId: string;
  readonly startedAt: string;
  readonly model?: string;
  readonly mode?: SessionTurnMode;
  readonly status?: TurnJournalStatus;
  readonly endedAt?: string;
  readonly error?: string;
  readonly recovered?: boolean;
  readonly approvals?: readonly TurnApprovalRecord[];
}

export interface QueuedPromptRecord {
  readonly id: string;
  readonly text: string;
  readonly queuedAt: string;
}

export interface SessionJournalSnapshot {
  readonly turns: readonly TurnRecord[];
  readonly compactions: readonly CompactionRecord[];
  readonly queuedPrompts: readonly QueuedPromptRecord[];
}

interface TurnStartedEntry {
  readonly type: "turn_started";
  readonly seq: number;
  readonly runId: string;
  readonly startedAt: string;
  readonly model?: string;
  readonly mode?: SessionTurnMode;
}

interface TurnEndedEntry {
  readonly type: "turn_ended";
  readonly seq: number;
  readonly runId: string;
  readonly endedAt: string;
  readonly status: TurnJournalStatus;
  readonly error?: string;
  readonly recovered?: boolean;
}

interface ApprovalRequestedEntry {
  readonly type: "approval_requested";
  readonly seq: number;
  readonly runId: string;
  readonly approvalId: string;
  readonly tool: string;
  readonly requestedAt: string;
}

interface ApprovalResolvedEntry {
  readonly type: "approval_resolved";
  readonly seq: number;
  readonly runId: string;
  readonly approvalId: string;
  readonly approved: boolean;
  readonly resolvedAt: string;
  readonly reason: ApprovalResolutionReason;
}

interface QueuedPromptEntry {
  readonly type: "queued_prompt";
  readonly seq: number;
  readonly id: string;
  readonly text: string;
  readonly queuedAt: string;
}

interface QueuedPromptSettledEntry {
  readonly type: "queued_prompt_settled";
  readonly seq: number;
  readonly id: string;
  readonly outcome: "delivered" | "discarded";
  readonly settledAt: string;
}

interface CompactionStartedEntry {
  readonly type: "compaction_started";
  readonly seq: number;
  readonly id: string;
  readonly startedAt: string;
  readonly providerId: string;
  readonly model?: string;
}

interface CompactionEndedEntry {
  readonly type: "compaction_ended";
  readonly seq: number;
  readonly id: string;
  readonly endedAt: string;
  readonly status: CompactionJournalStatus;
  readonly mode?: CompactionMode;
  readonly error?: string;
}

type TurnJournalEntry =
  | TurnStartedEntry
  | TurnEndedEntry
  | ApprovalRequestedEntry
  | ApprovalResolvedEntry
  | QueuedPromptEntry
  | QueuedPromptSettledEntry
  | CompactionStartedEntry
  | CompactionEndedEntry;

const journalWrites = new Map<string, Promise<void>>();

function journalPath(directory: string, sessionId: string): string {
  const key = createHash("sha256").update(sessionId).digest("hex");
  return join(directory, `${key}.turns.jsonl`);
}

export async function appendTurnStarted(
  directory: string,
  sessionId: string,
  input: { readonly runId: string; readonly model?: string; readonly mode?: SessionTurnMode },
): Promise<void> {
  await appendEntry(directory, sessionId, {
    type: "turn_started",
    runId: input.runId,
    startedAt: new Date().toISOString(),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.mode === undefined ? {} : { mode: input.mode }),
  });
}

export async function appendTurnEnded(
  directory: string,
  sessionId: string,
  input: {
    readonly runId: string;
    readonly status: TurnJournalStatus;
    readonly error?: string;
    readonly recovered?: boolean;
  },
): Promise<void> {
  await appendEntry(directory, sessionId, {
    type: "turn_ended",
    runId: input.runId,
    endedAt: new Date().toISOString(),
    status: input.status,
    ...(input.error === undefined ? {} : { error: input.error.slice(0, 1_000) }),
    ...(input.recovered === undefined ? {} : { recovered: input.recovered }),
  });
}

export async function appendApprovalRequested(
  directory: string,
  sessionId: string,
  input: { readonly runId: string; readonly approvalId: string; readonly tool: string },
): Promise<void> {
  await appendEntry(directory, sessionId, {
    type: "approval_requested",
    runId: input.runId,
    approvalId: input.approvalId,
    tool: input.tool.slice(0, 120),
    requestedAt: new Date().toISOString(),
  });
}

export async function appendApprovalResolved(
  directory: string,
  sessionId: string,
  input: {
    readonly runId: string;
    readonly approvalId: string;
    readonly approved: boolean;
    readonly reason: ApprovalResolutionReason;
  },
): Promise<void> {
  await appendEntry(directory, sessionId, {
    type: "approval_resolved",
    runId: input.runId,
    approvalId: input.approvalId,
    approved: input.approved,
    resolvedAt: new Date().toISOString(),
    reason: input.reason,
  });
}

export async function appendQueuedPrompt(
  directory: string,
  sessionId: string,
  input: { readonly id: string; readonly text: string },
): Promise<void> {
  await appendEntry(directory, sessionId, {
    type: "queued_prompt",
    id: input.id,
    text: input.text.slice(0, 20_000),
    queuedAt: new Date().toISOString(),
  });
}

export async function settleQueuedPrompt(
  directory: string,
  sessionId: string,
  input: { readonly id: string; readonly outcome: "delivered" | "discarded" },
): Promise<void> {
  await appendEntry(directory, sessionId, {
    type: "queued_prompt_settled",
    id: input.id,
    outcome: input.outcome,
    settledAt: new Date().toISOString(),
  });
}

export async function appendCompactionStarted(
  directory: string,
  sessionId: string,
  input: { readonly id: string; readonly providerId: string; readonly model?: string },
): Promise<void> {
  await appendEntry(directory, sessionId, {
    type: "compaction_started",
    id: input.id,
    startedAt: new Date().toISOString(),
    providerId: input.providerId.slice(0, 200),
    ...(input.model === undefined ? {} : { model: input.model.slice(0, 300) }),
  });
}

export async function appendCompactionEnded(
  directory: string,
  sessionId: string,
  input: {
    readonly id: string;
    readonly status: CompactionJournalStatus;
    readonly mode?: CompactionMode;
    readonly error?: string;
  },
): Promise<void> {
  await appendEntry(directory, sessionId, {
    type: "compaction_ended",
    id: input.id,
    endedAt: new Date().toISOString(),
    status: input.status,
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    ...(input.error === undefined ? {} : { error: input.error.slice(0, 1_000) }),
  });
}

export async function readQueuedPrompts(
  directory: string,
  sessionId: string,
): Promise<readonly QueuedPromptRecord[]> {
  return projectQueuedPrompts(await readEntries(journalPath(directory, sessionId)));
}

export async function readCompactionHistory(
  directory: string,
  sessionId: string,
): Promise<readonly CompactionRecord[]> {
  return projectCompactions(await readEntries(journalPath(directory, sessionId)));
}

export async function readTurnHistory(
  directory: string,
  sessionId: string,
): Promise<readonly TurnRecord[]> {
  const entries = await readEntries(journalPath(directory, sessionId));
  return projectTurns(entries);
}

export async function readSessionJournalSnapshot(
  directory: string,
  sessionId: string,
  options: { readonly recoverInterrupted?: boolean } = {},
): Promise<SessionJournalSnapshot> {
  const path = journalPath(directory, sessionId);
  let content: Buffer;
  try {
    content = await readFile(path);
  } catch (error) {
    if (isMissingFile(error)) {
      return { turns: [], compactions: [], queuedPrompts: [] };
    }
    throw error;
  }

  const hasBrokenTail = content.length > 0 && content[content.length - 1] !== 0x0a;
  const entries = parseEntriesText(content.toString("utf8"));
  const snapshot: SessionJournalSnapshot = {
    turns: projectTurns(entries),
    compactions: projectCompactions(entries),
    queuedPrompts: projectQueuedPrompts(entries),
  };

  if (!options.recoverInterrupted) return snapshot;

  const needsRecovery = hasBrokenTail
    || snapshot.turns.some((turn) => turn.status === undefined)
    || snapshot.compactions.some((compaction) => compaction.status === undefined);
  if (!needsRecovery) return snapshot;

  return recoverJournalSnapshotLocked(path);
}

export async function deleteTurnHistory(directory: string, sessionId: string): Promise<void> {
  const path = journalPath(directory, sessionId);
  const partialPrefix = `${basename(path)}.`;
  const files = await readdir(dirname(path)).catch((error: unknown) => {
    if (isMissingFile(error)) return [];
    throw error;
  });
  await Promise.all(files
    .filter((file) => file === basename(path)
      || (file.startsWith(partialPrefix)
        && (file.endsWith(".partial") || file.endsWith(".tmp"))))
    .map((file) => unlink(join(dirname(path), file))));
}

export async function recoverInterruptedTurns(
  directory: string,
  sessionId: string,
): Promise<readonly TurnRecord[]> {
  const path = journalPath(directory, sessionId);
  const snapshot = await recoverJournalSnapshotLocked(path);
  return snapshot.turns;
}

async function recoverJournalSnapshotLocked(path: string): Promise<SessionJournalSnapshot> {
  return withJournalLock(path, async () => {
    const entries = await loadAndRepair(path);
    const turns = projectTurns(entries);
    for (const turn of turns) {
      if (turn.status !== undefined) continue;
      const unresolvedApprovals = projectApprovals(entries)
        .filter((approval) => approval.runId === turn.runId && approval.record.approved === undefined);
      for (const approval of unresolvedApprovals) {
        const resolution: ApprovalResolvedEntry = {
          type: "approval_resolved",
          seq: nextSequence(entries),
          runId: turn.runId,
          approvalId: approval.record.approvalId,
          approved: false,
          resolvedAt: new Date().toISOString(),
          reason: "interrupted",
        };
        await appendFile(path, `${JSON.stringify(resolution)}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
        entries.push(resolution);
      }
      const seq = nextSequence(entries);
      const entry: TurnEndedEntry = {
        type: "turn_ended",
        seq,
        runId: turn.runId,
        endedAt: new Date().toISOString(),
        status: "interrupted",
        recovered: true,
      };
      await appendFile(path, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
      entries.push(entry);
    }
    await recoverCompactions(path, entries);
    return {
      turns: projectTurns(entries),
      compactions: projectCompactions(entries),
      queuedPrompts: projectQueuedPrompts(entries),
    };
  });
}

async function recoverCompactions(
  path: string,
  entries: TurnJournalEntry[],
): Promise<void> {
  const ended = new Set(entries.flatMap((entry) =>
    entry.type === "compaction_ended" ? [entry.id] : []));
  for (const record of projectCompactions(entries)) {
    if (record.status !== undefined || ended.has(record.id)) continue;
    const entry: CompactionEndedEntry = {
      type: "compaction_ended",
      seq: nextSequence(entries),
      id: record.id,
      endedAt: new Date().toISOString(),
      status: "interrupted",
    };
    await appendFile(path, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
    entries.push(entry);
  }
}

async function appendEntry(
  directory: string,
  sessionId: string,
  input:
    | Omit<TurnStartedEntry, "seq">
    | Omit<TurnEndedEntry, "seq">
    | Omit<ApprovalRequestedEntry, "seq">
    | Omit<ApprovalResolvedEntry, "seq">
    | Omit<QueuedPromptEntry, "seq">
    | Omit<QueuedPromptSettledEntry, "seq">
    | Omit<CompactionStartedEntry, "seq">
    | Omit<CompactionEndedEntry, "seq">,
): Promise<void> {
  const path = journalPath(directory, sessionId);
  await withJournalLock(path, async () => {
    await mkdir(dirname(path), { recursive: true });
    const entries = await loadAndRepair(path);
    const entry = { ...input, seq: nextSequence(entries) } as TurnJournalEntry;
    await appendFile(path, `${JSON.stringify(entry)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  });
}

function parseEntriesText(content: string): TurnJournalEntry[] {
  return content.split(/\r?\n/).flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const entry: unknown = JSON.parse(line);
      return isTurnJournalEntry(entry) ? [entry] : [];
    } catch {
      return [];
    }
  });
}

async function readEntries(path: string): Promise<TurnJournalEntry[]> {
  try {
    const content = await readFile(path, "utf8");
    return parseEntriesText(content);
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
}

async function loadAndRepair(path: string): Promise<TurnJournalEntry[]> {
  let content: Buffer;
  try {
    content = await readFile(path);
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }

  if (content.length > 0 && content[content.length - 1] !== 0x0a) {
    const lastLineBreak = content.lastIndexOf(0x0a);
    const tailOffset = lastLineBreak + 1;
    const tail = content.subarray(tailOffset).toString("utf8");
    try {
      const entry: unknown = JSON.parse(tail);
      if (isTurnJournalEntry(entry)) {
        await appendFile(path, "\n", { encoding: "utf8" });
      } else {
        await preserveBrokenTail(path, tail);
        await truncate(path, tailOffset);
      }
    } catch {
      await preserveBrokenTail(path, tail);
      await truncate(path, tailOffset);
    }
  }
  return readEntries(path);
}

async function preserveBrokenTail(path: string, tail: string): Promise<void> {
  if (!tail) return;
  const backupPath = `${path}.${Date.now()}.partial`;
  await writeFile(backupPath, tail, { encoding: "utf8", mode: 0o600 }).catch(() => undefined);
}

function projectTurns(entries: readonly TurnJournalEntry[]): TurnRecord[] {
  const turns = new Map<string, TurnRecord>();
  const approvals = projectApprovals(entries);
  for (const entry of entries) {
    if (entry.type === "turn_started") {
      turns.set(entry.runId, {
        runId: entry.runId,
        startedAt: entry.startedAt,
        ...(entry.model === undefined ? {} : { model: entry.model }),
        ...(entry.mode === undefined ? {} : { mode: entry.mode }),
      });
      continue;
    }
    if (entry.type === "approval_requested"
      || entry.type === "approval_resolved"
      || entry.type === "queued_prompt"
      || entry.type === "queued_prompt_settled"
      || entry.type === "compaction_started"
      || entry.type === "compaction_ended") continue;
    const turn = turns.get(entry.runId);
    if (!turn) continue;
    turns.set(entry.runId, {
      ...turn,
      status: entry.status,
      endedAt: entry.endedAt,
      ...(entry.error === undefined ? {} : { error: entry.error }),
      ...(entry.recovered === undefined ? {} : { recovered: entry.recovered }),
    });
  }
  return [...turns.values()].map((turn) => {
    const turnApprovals = approvals
      .filter((approval) => approval.runId === turn.runId)
      .map((approval) => approval.record);
    return turnApprovals.length ? { ...turn, approvals: turnApprovals } : turn;
  });
}

function projectQueuedPrompts(
  entries: readonly TurnJournalEntry[],
): QueuedPromptRecord[] {
  const settled = new Set(entries.flatMap((entry) =>
    entry.type === "queued_prompt_settled" ? [entry.id] : []));
  const queued = new Map<string, QueuedPromptRecord>();
  for (const entry of entries) {
    if (entry.type !== "queued_prompt" || settled.has(entry.id)) continue;
    queued.set(entry.id, { id: entry.id, text: entry.text, queuedAt: entry.queuedAt });
  }
  return [...queued.values()];
}

function projectApprovals(
  entries: readonly TurnJournalEntry[],
): Array<{ readonly runId: string; readonly record: TurnApprovalRecord }> {
  const approvals = new Map<string, { runId: string; record: TurnApprovalRecord }>();
  for (const entry of entries) {
    if (entry.type === "approval_requested") {
      approvals.set(entry.approvalId, {
        runId: entry.runId,
        record: {
          approvalId: entry.approvalId,
          tool: entry.tool,
          requestedAt: entry.requestedAt,
        },
      });
      continue;
    }
    if (entry.type !== "approval_resolved") continue;
    const previous = approvals.get(entry.approvalId);
    if (!previous) continue;
    approvals.set(entry.approvalId, {
      runId: previous.runId,
      record: {
        ...previous.record,
        approved: entry.approved,
        resolvedAt: entry.resolvedAt,
        reason: entry.reason,
      },
    });
  }
  return [...approvals.values()];
}

function projectCompactions(entries: readonly TurnJournalEntry[]): CompactionRecord[] {
  const records = new Map<string, CompactionRecord>();
  for (const entry of entries) {
    if (entry.type === "compaction_started") {
      records.set(entry.id, {
        id: entry.id,
        startedAt: entry.startedAt,
        providerId: entry.providerId,
        ...(entry.model === undefined ? {} : { model: entry.model }),
      });
      continue;
    }
    if (entry.type !== "compaction_ended") continue;
    const record = records.get(entry.id);
    if (!record) continue;
    records.set(entry.id, {
      ...record,
      status: entry.status,
      endedAt: entry.endedAt,
      ...(entry.mode === undefined ? {} : { mode: entry.mode }),
      ...(entry.error === undefined ? {} : { error: entry.error }),
    });
  }
  return [...records.values()];
}

function nextSequence(entries: readonly TurnJournalEntry[]): number {
  return entries.reduce((largest, entry) => Math.max(largest, entry.seq), 0) + 1;
}

function isTurnJournalEntry(value: unknown): value is TurnJournalEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  if (!Number.isSafeInteger(entry.seq) || (entry.seq as number) < 1) return false;
  if (entry.type === "queued_prompt") {
    return typeof entry.id === "string"
      && Boolean(entry.id)
      && entry.id.length <= 200
      && typeof entry.text === "string"
      && entry.text.length <= 20_000
      && isTimestamp(entry.queuedAt);
  }
  if (entry.type === "queued_prompt_settled") {
    return typeof entry.id === "string"
      && Boolean(entry.id)
      && entry.id.length <= 200
      && (entry.outcome === "delivered" || entry.outcome === "discarded")
      && isTimestamp(entry.settledAt);
  }
  if (entry.type === "compaction_started") {
    return typeof entry.id === "string"
      && Boolean(entry.id)
      && entry.id.length <= 200
      && isTimestamp(entry.startedAt)
      && typeof entry.providerId === "string"
      && entry.providerId.length <= 200
      && (entry.model === undefined
        || (typeof entry.model === "string" && entry.model.length <= 300));
  }
  if (entry.type === "compaction_ended") {
    return typeof entry.id === "string"
      && Boolean(entry.id)
      && entry.id.length <= 200
      && isTimestamp(entry.endedAt)
      && isCompactionJournalStatus(entry.status)
      && (entry.mode === undefined || isCompactionMode(entry.mode))
      && (entry.error === undefined || typeof entry.error === "string");
  }
  if (typeof entry.runId !== "string" || !entry.runId || entry.runId.length > 200) return false;
  if (entry.type === "turn_started") {
    return isTimestamp(entry.startedAt)
      && (entry.model === undefined
        || (typeof entry.model === "string" && entry.model.length <= 300));
  }
  if (entry.type === "turn_ended") {
    return isTimestamp(entry.endedAt)
      && isTurnJournalStatus(entry.status)
      && (entry.error === undefined || typeof entry.error === "string")
      && (entry.recovered === undefined || typeof entry.recovered === "boolean");
  }
  if (entry.type === "approval_requested") {
    return typeof entry.approvalId === "string"
      && Boolean(entry.approvalId)
      && entry.approvalId.length <= 200
      && typeof entry.tool === "string"
      && entry.tool.length <= 120
      && isTimestamp(entry.requestedAt);
  }
  if (entry.type === "approval_resolved") {
    return typeof entry.approvalId === "string"
      && Boolean(entry.approvalId)
      && entry.approvalId.length <= 200
      && typeof entry.approved === "boolean"
      && isTimestamp(entry.resolvedAt)
      && isApprovalResolutionReason(entry.reason);
  }
  return false;
}

function isCompactionJournalStatus(value: unknown): value is CompactionJournalStatus {
  return value === "completed" || value === "failed" || value === "interrupted";
}

function isCompactionMode(value: unknown): value is CompactionMode {
  return value === "provider" || value === "summary";
}

function isApprovalResolutionReason(value: unknown): value is ApprovalResolutionReason {
  return value === "user"
    || value === "timeout"
    || value === "cancelled"
    || value === "interrupted"
    || value === "error";
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isTurnJournalStatus(value: unknown): value is TurnJournalStatus {
  return value === "completed"
    || value === "aborted"
    || value === "error"
    || value === "interrupted"
    || value === "budget_exhausted";
}

async function withJournalLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const previous = journalWrites.get(path) ?? Promise.resolve();
  let release = (): void => {};
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  const tail = previous.then(() => gate);
  journalWrites.set(path, tail);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (journalWrites.get(path) === tail) journalWrites.delete(path);
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
