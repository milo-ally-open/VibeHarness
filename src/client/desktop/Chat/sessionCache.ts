import type { ComposerMode } from "./slashCommands.js";
import { normalizeWorkspacePathKey } from "../Renderer/uiStateStorage.js";

export const DEFAULT_SESSION_MESSAGE_TAIL = 40;

export interface SessionSnapshotSummary {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly title?: string;
  readonly preview?: string;
  readonly model?: string;
  readonly mode?: ComposerMode;
  readonly traceId?: string;
  readonly goal?: { readonly status?: string; readonly objective?: string };
  readonly totalMessageCount?: number;
  readonly hasMoreBefore?: boolean;
  readonly messages?: readonly unknown[];
  readonly turns?: readonly { readonly status?: string; readonly endedAt?: string }[];
  readonly compactions?: readonly unknown[];
  readonly queuedPrompts?: readonly unknown[];
  readonly usage?: { readonly calls?: number };
}

export interface CachedSessionEntry<T> {
  readonly session: T;
  readonly tailApplied: number;
  readonly cachedAt: number;
}

type InFlightSessionFetch<T> = {
  readonly token: symbol;
  readonly promise: Promise<T>;
};

export class SessionDetailFetchInvalidatedError extends Error {
  constructor() {
    super("Session detail request was invalidated before it completed.");
    this.name = "SessionDetailFetchInvalidatedError";
  }
}

export function sessionCacheKey(workspacePath: string, sessionId: string): string {
  return `${normalizeWorkspacePathKey(workspacePath)}::${sessionId}`;
}

export function sessionDetailChanged<T extends SessionSnapshotSummary>(
  previous: T,
  next: T,
): boolean {
  if (previous.id !== next.id) return true;
  if (previous.updatedAt !== next.updatedAt) return true;
  if ((previous.title ?? "") !== (next.title ?? "")) return true;
  if ((previous.model ?? "") !== (next.model ?? "")) return true;
  if ((previous.mode ?? "default") !== (next.mode ?? "default")) return true;
  if ((previous.goal?.status ?? "") !== (next.goal?.status ?? "")) return true;
  if ((previous.goal?.objective ?? "") !== (next.goal?.objective ?? "")) return true;
  if ((previous.messages?.length ?? 0) !== (next.messages?.length ?? 0)) return true;
  if ((previous.totalMessageCount ?? 0) !== (next.totalMessageCount ?? 0)) return true;
  if (Boolean(previous.hasMoreBefore) !== Boolean(next.hasMoreBefore)) return true;
  if ((previous.turns?.length ?? 0) !== (next.turns?.length ?? 0)) return true;
  const prevLastTurn = previous.turns?.[previous.turns.length - 1];
  const nextLastTurn = next.turns?.[next.turns.length - 1];
  if ((prevLastTurn?.status ?? "") !== (nextLastTurn?.status ?? "")) return true;
  if ((prevLastTurn?.endedAt ?? "") !== (nextLastTurn?.endedAt ?? "")) return true;
  if ((previous.compactions?.length ?? 0) !== (next.compactions?.length ?? 0)) return true;
  if ((previous.queuedPrompts?.length ?? 0) !== (next.queuedPrompts?.length ?? 0)) return true;
  if ((previous.usage?.calls ?? 0) !== (next.usage?.calls ?? 0)) return true;
  return false;
}

export function buildOptimisticSessionPlaceholder<T extends SessionSnapshotSummary>(
  sessionId: string,
  summary?: T | null,
): T {
  if (summary && summary.id === sessionId) {
    return {
      ...summary,
      messages: summary.messages ?? [],
      turns: summary.turns ?? [],
      compactions: summary.compactions ?? [],
      queuedPrompts: summary.queuedPrompts ?? [],
    };
  }
  const now = new Date().toISOString();
  return {
    id: sessionId,
    createdAt: now,
    updatedAt: now,
    messages: [],
    turns: [],
    compactions: [],
    queuedPrompts: [],
  } as unknown as T;
}

export function createSessionDetailCache<T extends SessionSnapshotSummary>(options: {
  readonly maxEntries?: number;
} = {}) {
  const maxEntries = Math.max(4, options.maxEntries ?? 16);
  const entries = new Map<string, CachedSessionEntry<T>>();
  const inFlight = new Map<string, InFlightSessionFetch<T>>();

  function invalidateInFlight(prefix: string): void {
    for (const key of inFlight.keys()) {
      if (key.startsWith(prefix)) inFlight.delete(key);
    }
  }

  function get(workspacePath: string, sessionId: string): CachedSessionEntry<T> | undefined {
    const key = sessionCacheKey(workspacePath, sessionId);
    const entry = entries.get(key);
    if (!entry) return undefined;
    // Promote to most-recently-used.
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  function set(workspacePath: string, sessionId: string, session: T, tailApplied: number): void {
    const key = sessionCacheKey(workspacePath, sessionId);
    entries.delete(key);
    entries.set(key, {
      session,
      tailApplied,
      cachedAt: Date.now(),
    });
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  function invalidate(workspacePath: string, sessionId: string): void {
    const prefix = `${sessionCacheKey(workspacePath, sessionId)}::`;
    entries.delete(sessionCacheKey(workspacePath, sessionId));
    invalidateInFlight(prefix);
  }

  function invalidateWorkspace(workspacePath: string): void {
    const prefix = `${normalizeWorkspacePathKey(workspacePath)}::`;
    for (const key of entries.keys()) {
      if (key.startsWith(prefix)) entries.delete(key);
    }
    invalidateInFlight(prefix);
  }

  function getOrStartFetch(requestKey: string, fetcher: () => Promise<T>): Promise<T> {
    const existing = inFlight.get(requestKey);
    if (existing) return existing.promise;
    const token = Symbol(requestKey);
    const promise = Promise.resolve().then(() => {
      if (inFlight.get(requestKey)?.token !== token) throw new SessionDetailFetchInvalidatedError();
      return fetcher();
    }).then((result) => {
      if (inFlight.get(requestKey)?.token !== token) throw new SessionDetailFetchInvalidatedError();
      return result;
    }).finally(() => {
      if (inFlight.get(requestKey)?.token === token) {
        inFlight.delete(requestKey);
      }
    });
    inFlight.set(requestKey, { token, promise });
    return promise;
  }

  return {
    get,
    set,
    invalidate,
    invalidateWorkspace,
    getOrStartFetch,
    size: () => entries.size,
  };
}
