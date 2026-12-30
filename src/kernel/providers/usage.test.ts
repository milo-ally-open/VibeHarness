import { expect, test } from "bun:test";
import { normalizeInclusiveInputUsage, readTokenCount, sumTokenCounts } from "./usage.js";

test("accepts only non-negative safe integer token counts", () => {
  expect(readTokenCount(0)).toBe(0);
  expect(readTokenCount(42)).toBe(42);
  expect(readTokenCount(-1)).toBeUndefined();
  expect(readTokenCount(1.5)).toBeUndefined();
  expect(readTokenCount(Number.NaN)).toBeUndefined();
  expect(readTokenCount(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
  expect(readTokenCount("42")).toBeUndefined();
});

test("keeps summed and uncached prompt counts non-negative and exact", () => {
  expect(sumTokenCounts(12, 4, 3)).toBe(19);
  expect(sumTokenCounts(Number.MAX_SAFE_INTEGER, 1)).toBe(Number.MAX_SAFE_INTEGER);
  expect(normalizeInclusiveInputUsage(20, 4, 5)).toEqual({
    inputTokens: 11,
    cacheReadTokens: 4,
    cacheWriteTokens: 5,
  });
  expect(normalizeInclusiveInputUsage(4, 9)).toEqual({ inputTokens: 0, cacheReadTokens: 4 });
  expect(normalizeInclusiveInputUsage(4, 3, 9)).toEqual({
    inputTokens: 0,
    cacheReadTokens: 3,
    cacheWriteTokens: 1,
  });
  expect(normalizeInclusiveInputUsage(-1, 0)).toEqual({ inputTokens: 0 });
});
