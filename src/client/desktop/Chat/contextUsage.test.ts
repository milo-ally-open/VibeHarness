import { expect, test } from "bun:test";
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  reconcileContextUsage,
  replaceRunContextUsage,
  resolveActiveContextUsage,
  resolveDisplayContextWindow,
} from "./contextUsage.js";

type TestContextUsage = { model?: string; usedTokens: number; contextWindow?: number };

test("prefers the context window reported by the latest request", () => {
  expect(resolveDisplayContextWindow(128_000, 96_000)).toEqual({
    tokens: 128_000,
    estimated: false,
  });
});

test("uses the selected model context window before the first request", () => {
  expect(resolveDisplayContextWindow(undefined, 200_000)).toEqual({
    tokens: 200_000,
    estimated: false,
  });
});

test("keeps context usage available for providers without a published context window", () => {
  expect(resolveDisplayContextWindow(undefined, undefined)).toEqual({
    tokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
    estimated: true,
  });
  expect(resolveDisplayContextWindow(Number.NaN, 0)).toEqual({
    tokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
    estimated: true,
  });
});

test("switching models hides stale live and saved context until the new estimate arrives", () => {
  const old = { model: "openai/a", usedTokens: 120, contextWindow: 128_000 };
  const next = { model: "anthropic/b", usedTokens: 90 };
  expect(resolveActiveContextUsage({ model: "anthropic/b", live: old, saved: old })).toBeNull();
  expect(resolveActiveContextUsage({ model: "anthropic/b", live: old, saved: next })).toEqual(next);
  expect(resolveActiveContextUsage<TestContextUsage>({ model: "anthropic/b", saved: { usedTokens: 12 }, savedModel: "openai/a" })).toBeNull();
  expect(resolveActiveContextUsage({ model: "anthropic/b", live: next, saved: old })).toEqual(next);
});

test("late usage from a previous model cannot overwrite the selected model", () => {
  const current = { model: "anthropic/b", usedTokens: 90 };
  const old = { usedTokens: 120, contextWindow: 128_000 };
  expect(reconcileContextUsage<TestContextUsage>(current, old, "openai/a", "anthropic/b")).toEqual(current);
  expect(reconcileContextUsage<TestContextUsage>(current, old, undefined, "anthropic/b")).toEqual(current);
  expect(reconcileContextUsage<TestContextUsage>(current, old, "anthropic/b", "anthropic/b"))
    .toEqual({ ...old, model: "anthropic/b" });
});

test("replaces stale run contextUsage after compaction and clears when undefined", () => {
  const stale = { model: "anthropic/claude-sonnet", usedTokens: 191_000, contextWindow: 200_000 };
  const compacted = { usedTokens: 24_000, contextWindow: 200_000 };
  expect(replaceRunContextUsage<TestContextUsage>(stale, compacted, undefined, "anthropic/claude-sonnet"))
    .toEqual(compacted);
  expect(replaceRunContextUsage<TestContextUsage>(stale, compacted, "anthropic/claude-sonnet", "anthropic/claude-sonnet"))
    .toEqual({ ...compacted, model: "anthropic/claude-sonnet" });
  expect(replaceRunContextUsage<TestContextUsage>(stale, compacted, "openai/gpt-5", "anthropic/claude-sonnet"))
    .toEqual(stale);
  expect(replaceRunContextUsage<TestContextUsage>(stale, undefined, "anthropic/claude-sonnet", "anthropic/claude-sonnet"))
    .toBeUndefined();
});
