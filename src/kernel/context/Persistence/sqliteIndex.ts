import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export interface IndexedSessionRow {
  readonly id: string;
  readonly title: string | null;
  readonly preview: string;
  readonly mode: string;
  readonly model: string | null;
  readonly trace_id: string | null;
  readonly goal_json: string | null;
  readonly is_subagent: number;
  readonly created_at: number;
  readonly updated_at: number;
  readonly indexed_mtime: number;
}

export interface IndexedSessionUpsert {
  readonly id: string;
  readonly title?: string | null;
  readonly preview?: string;
  readonly mode?: "default" | "plan" | "goal" | "learn";
  readonly model?: string | null;
  readonly traceId?: string | null;
  readonly goalJson?: string | null;
  readonly isSubagent?: boolean;
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly indexedMtime?: number;
}

export interface IndexedFtsDocument {
  readonly messageIndex: number;
  readonly role: "user" | "assistant";
  readonly text: string;
}

interface WorkspaceDbHandle {
  readonly db: Database;
  readonly statements: Array<ReturnType<Database["prepare"]>>;
  readonly getSession: ReturnType<Database["prepare"]>;
  readonly listSummaries: ReturnType<Database["prepare"]>;
  readonly upsertSession: ReturnType<Database["prepare"]>;
  readonly updateMetadata: ReturnType<Database["prepare"]>;
  readonly deleteSession: ReturnType<Database["prepare"]>;
  readonly deleteFtsBySession: ReturnType<Database["prepare"]>;
  readonly insertFts: ReturnType<Database["prepare"]>;
  readonly searchFts: ReturnType<Database["prepare"]>;
  readonly listIndexedMtimes: ReturnType<Database["prepare"]>;
}

const retainedHandles = new Map<string, WorkspaceDbHandle>();
const retainCounts = new Map<string, number>();

function indexDbPath(directory: string): string {
  return join(resolve(directory), "index.sqlite");
}

export function hasWorkspaceIndexDb(directory: string): boolean {
  const key = resolve(directory);
  return retainedHandles.has(key) || existsSync(indexDbPath(key));
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isSqliteBusyError(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && typeof error.code === "string"
    && error.code.startsWith("SQLITE_BUSY");
}

function createHandle(directory: string): WorkspaceDbHandle {
  const dir = resolve(directory);
  mkdirSync(dir, { recursive: true });
  const db = new Database(indexDbPath(dir), { create: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        db.exec(`
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = NORMAL;
          PRAGMA temp_store = MEMORY;
          PRAGMA cache_size = -16000;

          CREATE TABLE IF NOT EXISTS sessions (
            id            TEXT PRIMARY KEY,
            title         TEXT,
            preview       TEXT NOT NULL DEFAULT '',
            mode          TEXT NOT NULL DEFAULT 'default',
            model         TEXT,
            trace_id      TEXT,
            goal_json     TEXT,
            is_subagent   INTEGER NOT NULL DEFAULT 0,
            created_at    INTEGER NOT NULL,
            updated_at    INTEGER NOT NULL,
            indexed_mtime INTEGER NOT NULL DEFAULT 0
          );

          CREATE INDEX IF NOT EXISTS idx_sessions_list
            ON sessions(is_subagent, updated_at DESC);

          CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
            session_id UNINDEXED,
            message_index UNINDEXED,
            role UNINDEXED,
            title,
            content,
            tokenize = 'unicode61 remove_diacritics 2'
          );
        `);
        break;
      } catch (error) {
        if (!isSqliteBusyError(error) || attempt === 5) throw error;
        sleepSync(60 * (attempt + 1));
      }
    }
  } catch (error) {
    try {
      db.close(false);
    } catch {}
    throw error;
  }

  const getSession = db.prepare("SELECT * FROM sessions WHERE id = ?");
  const listSummaries = db.prepare(
    "SELECT id, title, preview, mode, created_at, updated_at FROM sessions WHERE is_subagent = 0 ORDER BY updated_at DESC LIMIT ?",
  );
  const upsertSession = db.prepare(`
    INSERT INTO sessions (
      id, title, preview, mode, model, trace_id, goal_json, is_subagent, created_at, updated_at, indexed_mtime
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = COALESCE(excluded.title, sessions.title),
      preview = CASE WHEN excluded.preview != '' THEN excluded.preview ELSE sessions.preview END,
      mode = COALESCE(excluded.mode, sessions.mode),
      model = COALESCE(excluded.model, sessions.model),
      trace_id = COALESCE(excluded.trace_id, sessions.trace_id),
      goal_json = COALESCE(excluded.goal_json, sessions.goal_json),
      is_subagent = excluded.is_subagent,
      created_at = MIN(sessions.created_at, excluded.created_at),
      updated_at = MAX(sessions.updated_at, excluded.updated_at),
      indexed_mtime = MAX(sessions.indexed_mtime, excluded.indexed_mtime)
  `);
  const updateMetadata = db.prepare(`
    INSERT INTO sessions (
      id, title, preview, mode, model, trace_id, goal_json, is_subagent, created_at, updated_at, indexed_mtime
    ) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      mode = excluded.mode,
      model = excluded.model,
      trace_id = excluded.trace_id,
      goal_json = excluded.goal_json
  `);
  const deleteSession = db.prepare("DELETE FROM sessions WHERE id = ?");
  const deleteFtsBySession = db.prepare("DELETE FROM messages_fts WHERE session_id = ?");
  const insertFts = db.prepare(
    "INSERT INTO messages_fts (session_id, message_index, role, title, content) VALUES (?, ?, ?, ?, ?)",
  );
  const searchFts = db.prepare(
    "SELECT DISTINCT session_id FROM messages_fts WHERE messages_fts MATCH ? LIMIT ?",
  );
  const listIndexedMtimes = db.prepare("SELECT id, indexed_mtime FROM sessions");

  return {
    db,
    statements: [
      getSession,
      listSummaries,
      upsertSession,
      updateMetadata,
      deleteSession,
      deleteFtsBySession,
      insertFts,
      searchFts,
      listIndexedMtimes,
    ],
    getSession,
    listSummaries,
    upsertSession,
    updateMetadata,
    deleteSession,
    deleteFtsBySession,
    insertFts,
    searchFts,
    listIndexedMtimes,
  };
}

function closeHandle(handle: WorkspaceDbHandle): void {
  for (const statement of handle.statements) {
    try {
      statement.finalize();
    } catch {
      // Already finalized
    }
  }
  try {
    handle.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // Best-effort checkpoint
  }
  handle.db.close(false);
}

function withDb<T>(directory: string, fn: (handle: WorkspaceDbHandle) => T): T {
  const key = resolve(directory);
  const retained = retainedHandles.get(key);
  if (retained) return fn(retained);
  const transient = createHandle(key);
  try {
    return fn(transient);
  } finally {
    closeHandle(transient);
  }
}

export function retainWorkspaceIndexDb(directory: string): void {
  const key = resolve(directory);
  const count = (retainCounts.get(key) ?? 0) + 1;
  retainCounts.set(key, count);
  if (!retainedHandles.has(key)) {
    try {
      retainedHandles.set(key, createHandle(key));
    } catch (error) {
      if (!isSqliteBusyError(error)) throw error;
      console.warn(`Could not pre-open index.sqlite for '${key}' during startup:`, error);
    }
  }
}

export function releaseWorkspaceIndexDb(directory: string): void {
  const key = resolve(directory);
  const count = (retainCounts.get(key) ?? 0) - 1;
  if (count > 0) {
    retainCounts.set(key, count);
    return;
  }
  retainCounts.delete(key);
  const handle = retainedHandles.get(key);
  if (handle) {
    retainedHandles.delete(key);
    closeHandle(handle);
  }
}

export function closeWorkspaceIndexDb(directory?: string): void {
  if (directory !== undefined) {
    const key = resolve(directory);
    retainCounts.delete(key);
    const existing = retainedHandles.get(key);
    if (existing) {
      retainedHandles.delete(key);
      closeHandle(existing);
    }
    return;
  }
  retainCounts.clear();
  for (const [key, handle] of retainedHandles) {
    retainedHandles.delete(key);
    closeHandle(handle);
  }
}

export function upsertIndexedSession(directory: string, entry: IndexedSessionUpsert): void {
  withDb(directory, (handle) => {
    const now = Date.now();
    handle.upsertSession.run(
      entry.id,
      entry.title ?? null,
      entry.preview ?? "",
      entry.mode ?? "default",
      entry.model ?? null,
      entry.traceId ?? null,
      entry.goalJson ?? null,
      entry.isSubagent ?? entry.id.startsWith("subagent-") ? 1 : 0,
      entry.createdAt ?? now,
      entry.updatedAt ?? now,
      entry.indexedMtime ?? 0,
    );
  });
}

export function replaceIndexedSessionMetadata(
  directory: string,
  sessionId: string,
  metadata: {
    readonly title?: string;
    readonly mode?: "default" | "plan" | "goal" | "learn";
    readonly model?: string;
    readonly traceId?: string;
    readonly goalJson?: string | null;
  },
): void {
  withDb(directory, (handle) => {
    const now = Date.now();
    handle.updateMetadata.run(
      sessionId,
      metadata.title ?? null,
      metadata.mode ?? "default",
      metadata.model ?? null,
      metadata.traceId ?? null,
      metadata.goalJson ?? null,
      sessionId.startsWith("subagent-") ? 1 : 0,
      now,
      now,
    );
  });
}

export function getIndexedSession(directory: string, sessionId: string): IndexedSessionRow | undefined {
  return withDb(directory, (handle) =>
    (handle.getSession.get(sessionId) as IndexedSessionRow | null) ?? undefined);
}

export function listIndexedSessionSummaries(
  directory: string,
  limit = 200,
): IndexedSessionRow[] {
  return withDb(directory, (handle) =>
    handle.listSummaries.all(limit) as IndexedSessionRow[]);
}

export function listIndexedSessionMtimes(directory: string): Map<string, number> {
  return withDb(directory, (handle) => {
    const rows = handle.listIndexedMtimes.all() as Array<{ id: string; indexed_mtime: number }>;
    return new Map(rows.map((row) => [row.id, row.indexed_mtime]));
  });
}

export function replaceSessionFtsDocuments(
  directory: string,
  sessionId: string,
  title: string,
  documents: readonly IndexedFtsDocument[],
): void {
  withDb(directory, (handle) => {
    const tx = handle.db.transaction(() => {
      handle.deleteFtsBySession.run(sessionId);
      if (title) {
        handle.insertFts.run(sessionId, -1, "title", title, "");
      }
      for (const doc of documents) {
        handle.insertFts.run(sessionId, doc.messageIndex, doc.role, title, doc.text);
      }
    });
    tx();
  });
}

export function deleteIndexedSession(directory: string, sessionId: string): void {
  withDb(directory, (handle) => {
    const tx = handle.db.transaction(() => {
      handle.deleteFtsBySession.run(sessionId);
      handle.deleteSession.run(sessionId);
    });
    tx();
  });
}

/** Escape user query for safe FTS5 phrase/prefix matching. */
export function buildFtsMatchQuery(raw: string): string | undefined {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((token) => token.replaceAll('"', '""'))
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return undefined;
  return tokens.map((token) => `"${token}"`).join(" AND ");
}

export function queryIndexedSessionIdsByFts(
  directory: string,
  rawQuery: string,
  limit = 100,
): string[] | undefined {
  const match = buildFtsMatchQuery(rawQuery);
  if (!match) return undefined;
  return withDb(directory, (handle) => {
    try {
      const rows = handle.searchFts.all(match, limit) as Array<{ session_id: string }>;
      return rows.map((row) => row.session_id);
    } catch {
      return undefined;
    }
  });
}
