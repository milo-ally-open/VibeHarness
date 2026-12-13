import { createHash } from "node:crypto";
import {
  createServiceToken,
  definePlugin,
  type ModelToolSpec,
  type ServiceToken,
  type Usage,
} from "@vibeharness/sdk";

export type CacheState = "warm" | "cold" | "no_hit" | "unknown";

export interface CacheDiagnosticRequest {
  readonly runId: string;
  readonly sessionId: string;
  readonly providerId: string;
  readonly model?: string;
  readonly instructions?: string;
  readonly tools?: readonly ModelToolSpec[];
}

export interface CacheRequestDiagnostic {
  readonly state: CacheState;
  readonly reason: string;
  readonly prefixChanged: boolean;
  readonly changedSegments: readonly string[];
  readonly hadSamePrefixBefore: boolean;
  readonly idleMs: number;
}

export interface CacheRunDiagnostics {
  readonly requestCount: number;
  readonly states: Readonly<Record<CacheState, number>>;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly hitRate: number | null;
  readonly latest: CacheRequestDiagnostic;
}

interface PrefixSnapshot {
  readonly system: string;
  readonly tools: string;
  readonly toolHashes: readonly string[];
  readonly toolNames: readonly string[];
}

interface PreviousPrefix {
  readonly snapshot: PrefixSnapshot;
  readonly requestedAt: number;
}

interface PendingRequest {
  readonly prefixChanged: boolean;
  readonly changedSegments: readonly string[];
  readonly hadSamePrefixBefore: boolean;
  diagnostic: CacheRequestDiagnostic;
}

interface MutableRun {
  readonly requests: Map<string, PendingRequest>;
  readonly states: Record<CacheState, number>;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  sawCacheRead: boolean;
  sawCacheWrite: boolean;
  latestRequestId?: string;
}

export interface CacheDiagnostics {
  beginRequest(input: CacheDiagnosticRequest): string;
  recordUsage(runId: string, requestId: string, usage: Usage): void;
  getRun(runId: string): CacheRunDiagnostics | undefined;
}

export const CacheDiagnosticsToken: ServiceToken<CacheDiagnostics> = createServiceToken(
  "vibeharness.agent.cache-diagnostics",
);

const MAX_TRACKED_PREFIXES = 512;
const MAX_TRACKED_RUNS = 128;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function snapshot(input: CacheDiagnosticRequest): PrefixSnapshot {
  const tools = input.tools ?? [];
  const toolHashes = tools.map((tool) => digest(stableJson(tool)));
  return {
    system: digest(input.instructions ?? ""),
    tools: digest(stableJson(tools)),
    toolHashes,
    toolNames: tools.map((tool) => tool.name),
  };
}

function comparePrefix(
  previous: PrefixSnapshot | undefined,
  next: PrefixSnapshot,
): { changed: boolean; segments: string[] } {
  if (!previous) return { changed: false, segments: [] };

  const segments: string[] = [];
  const sharedTools = Math.min(previous.toolHashes.length, next.toolHashes.length);
  for (let index = 0; index < sharedTools; index += 1) {
    if (previous.toolHashes[index] !== next.toolHashes[index]) {
      segments.push(`tools[${next.toolNames[index] ?? `#${index}`}]`);
    }
  }
  if (previous.toolHashes.length !== next.toolHashes.length && segments.length === 0) {
    segments.push("tools");
  }
  if (previous.system !== next.system) segments.push("instructions");
  if (previous.tools !== next.tools && segments.length === 0) segments.push("tools");
  return { changed: segments.length > 0, segments };
}

function initialDiagnostic(input: {
  prefixChanged: boolean;
  changedSegments: readonly string[];
  hadSamePrefixBefore: boolean;
  idleMs: number;
}): CacheRequestDiagnostic {
  if (input.prefixChanged) {
    return {
      state: "cold",
      reason: `prefix_changed:${input.changedSegments.join("+")}`,
      prefixChanged: true,
      changedSegments: input.changedSegments,
      hadSamePrefixBefore: input.hadSamePrefixBefore,
      idleMs: input.idleMs,
    };
  }
  if (!input.hadSamePrefixBefore) {
    return {
      state: "cold",
      reason: "first_request",
      prefixChanged: false,
      changedSegments: [],
      hadSamePrefixBefore: false,
      idleMs: input.idleMs,
    };
  }
  return {
    state: "unknown",
    reason: "awaiting_provider_usage",
    prefixChanged: false,
    changedSegments: [],
    hadSamePrefixBefore: true,
    idleMs: input.idleMs,
  };
}

function classifyUsage(
  request: PendingRequest,
  usage: Usage,
): CacheRequestDiagnostic {
  const details = {
    prefixChanged: request.prefixChanged,
    changedSegments: request.changedSegments,
    hadSamePrefixBefore: request.hadSamePrefixBefore,
  };
  if (typeof usage.cacheReadTokens !== "number") {
    return { ...request.diagnostic, state: "unknown", reason: "not_reported" };
  }
  if (usage.cacheReadTokens > 0) {
    return {
      ...request.diagnostic,
      ...details,
      state: "warm",
      reason: request.prefixChanged
        ? `prefix_changed_with_hit:${request.changedSegments.join("+")}`
        : "cache_hit",
    };
  }
  if (request.prefixChanged) return request.diagnostic;
  if (!request.hadSamePrefixBefore) return request.diagnostic;
  if ((usage.cacheWriteTokens ?? 0) > 0) {
    return { ...request.diagnostic, state: "no_hit", reason: "cache_write_without_readback" };
  }
  return { ...request.diagnostic, state: "no_hit", reason: "stable_prefix_without_cache_read" };
}

export function createCacheDiagnostics(options: { readonly now?: () => number } = {}): CacheDiagnostics {
  const now = options.now ?? Date.now;
  const previousPrefixes = new Map<string, PreviousPrefix>();
  const runs = new Map<string, MutableRun>();
  let nextRequestId = 0;

  const getRun = (runId: string): MutableRun => {
    let run = runs.get(runId);
    if (run) return run;
    run = {
      requests: new Map(),
      states: { warm: 0, cold: 0, no_hit: 0, unknown: 0 },
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      sawCacheRead: false,
      sawCacheWrite: false,
    };
    runs.set(runId, run);
    while (runs.size > MAX_TRACKED_RUNS) {
      const oldest = runs.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      runs.delete(oldest);
    }
    return run;
  };

  return {
    beginRequest(input) {
      const prefixKey = `${input.providerId}\u0000${input.model ?? ""}\u0000${input.sessionId}`;
      const next = snapshot(input);
      const previous = previousPrefixes.get(prefixKey);
      const diff = comparePrefix(previous?.snapshot, next);
      const hadSamePrefixBefore = previous !== undefined && !diff.changed;
      const requestedAt = now();
      const idleMs = previous === undefined ? 0 : Math.max(0, requestedAt - previous.requestedAt);
      const request: PendingRequest = {
        prefixChanged: diff.changed,
        changedSegments: diff.segments,
        hadSamePrefixBefore,
        diagnostic: initialDiagnostic({
          prefixChanged: diff.changed,
          changedSegments: diff.segments,
          hadSamePrefixBefore,
          idleMs,
        }),
      };
      previousPrefixes.delete(prefixKey);
      previousPrefixes.set(prefixKey, { snapshot: next, requestedAt });
      while (previousPrefixes.size > MAX_TRACKED_PREFIXES) {
        const oldest = previousPrefixes.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        previousPrefixes.delete(oldest);
      }

      const run = getRun(input.runId);
      const requestId = `${input.runId}:${++nextRequestId}`;
      run.requests.set(requestId, request);
      run.states[request.diagnostic.state] += 1;
      run.latestRequestId = requestId;
      return requestId;
    },
    recordUsage(runId, requestId, usage) {
      const run = runs.get(runId);
      const request = run?.requests.get(requestId);
      if (!run || !request) return;
      run.states[request.diagnostic.state] -= 1;
      request.diagnostic = classifyUsage(request, usage);
      run.states[request.diagnostic.state] += 1;
      run.inputTokens += usage.inputTokens;
      run.outputTokens += usage.outputTokens;
      if (usage.cacheReadTokens !== undefined) {
        run.cacheReadTokens += usage.cacheReadTokens;
        run.sawCacheRead = true;
      }
      if (usage.cacheWriteTokens !== undefined) {
        run.cacheWriteTokens += usage.cacheWriteTokens;
        run.sawCacheWrite = true;
      }
    },
    getRun(runId) {
      const run = runs.get(runId);
      if (!run) return undefined;
      const latest = run.latestRequestId
        ? run.requests.get(run.latestRequestId)?.diagnostic
        : undefined;
      if (!latest) return undefined;
      const cacheReadTokens = run.sawCacheRead ? run.cacheReadTokens : undefined;
      const cacheWriteTokens = run.sawCacheWrite ? run.cacheWriteTokens : undefined;
      const promptTokens = run.inputTokens
        + (cacheReadTokens ?? 0)
        + (cacheWriteTokens ?? 0);
      return {
        requestCount: run.requests.size,
        states: { ...run.states },
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
        ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
        hitRate: cacheReadTokens === undefined
          ? null
          : promptTokens === 0 ? 0 : cacheReadTokens / promptTokens,
        latest,
      };
    },
  };
}

export const cacheDiagnostics = definePlugin({
  name: "@vibeharness/agent.cache-diagnostics",
  version: "0.1.0",
  provides: [CacheDiagnosticsToken],
}, (context) => {
  context.provide(CacheDiagnosticsToken, createCacheDiagnostics());
});
