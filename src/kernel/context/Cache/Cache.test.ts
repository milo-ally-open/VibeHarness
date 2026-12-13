import { expect, test } from "bun:test";
import { createCacheDiagnostics } from "./cacheDiagnostics.js";

const tool = {
  name: "read",
  description: "Read source files.",
  jsonSchema: { type: "object", properties: { path: { type: "string" } } },
};

test("records a cold first request and a warm hit on a stable session prefix", () => {
  const cache = createCacheDiagnostics({ now: () => 1_000 });
  const request = {
    runId: "run-1",
    sessionId: "session-1",
    providerId: "openai",
    model: "gpt-test",
    instructions: "Use read carefully.",
    tools: [tool],
  };

  const first = cache.beginRequest(request);
  cache.recordUsage("run-1", first, {
    inputTokens: 900,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheWriteTokens: 1_100,
  });
  expect(cache.getRun("run-1")?.latest).toMatchObject({
    state: "cold",
    reason: "first_request",
    hadSamePrefixBefore: false,
  });

  const second = cache.beginRequest({ ...request, runId: "run-2" });
  cache.recordUsage("run-2", second, {
    inputTokens: 200,
    outputTokens: 15,
    cacheReadTokens: 1_800,
    cacheWriteTokens: 0,
  });
  expect(cache.getRun("run-2")?.latest).toMatchObject({
    state: "warm",
    reason: "cache_hit",
    hadSamePrefixBefore: true,
  });
  expect(cache.getRun("run-2")?.hitRate).toBeCloseTo(0.9);
});

test("attributes cold requests to changed instruction and tool segments without storing prompt text", () => {
  const cache = createCacheDiagnostics({ now: () => 2_000 });
  const base = {
    sessionId: "private-session",
    providerId: "deepseek-messages",
    model: "deepseek-flash",
    instructions: "Private instruction content.",
    tools: [tool],
  };
  const first = cache.beginRequest({ ...base, runId: "run-a" });
  cache.recordUsage("run-a", first, {
    inputTokens: 1_000,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });

  const changed = cache.beginRequest({
    ...base,
    runId: "run-b",
    instructions: "Changed private instruction content.",
    tools: [{ ...tool, description: "Read only approved files." }],
  });
  cache.recordUsage("run-b", changed, {
    inputTokens: 1_100,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });

  const latest = cache.getRun("run-b")?.latest;
  expect(latest).toMatchObject({
    state: "cold",
    prefixChanged: true,
    hadSamePrefixBefore: false,
  });
  expect(latest?.changedSegments).toContain("instructions");
  expect(latest?.changedSegments).toContain("tools[read]");
  expect(JSON.stringify(cache.getRun("run-b"))).not.toContain("Private instruction content");
});

test("keeps provider-unreported usage and repeated zero-read results distinct", () => {
  const cache = createCacheDiagnostics({ now: () => 3_000 });
  const request = {
    runId: "run-unknown",
    sessionId: "session-unknown",
    providerId: "custom",
    instructions: "Stable.",
    tools: [],
  };
  const first = cache.beginRequest(request);
  cache.recordUsage("run-unknown", first, { inputTokens: 1_000, outputTokens: 0 });
  expect(cache.getRun("run-unknown")?.latest).toMatchObject({
    state: "unknown",
    reason: "not_reported",
  });

  const next = cache.beginRequest({ ...request, runId: "run-no-hit" });
  cache.recordUsage("run-no-hit", next, {
    inputTokens: 1_000,
    outputTokens: 0,
    cacheReadTokens: 0,
  });
  expect(cache.getRun("run-no-hit")?.latest).toMatchObject({
    state: "no_hit",
    reason: "stable_prefix_without_cache_read",
    hadSamePrefixBefore: true,
  });
});
