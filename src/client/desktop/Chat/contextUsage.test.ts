import { expect, test } from "bun:test";
import { DEFAULT_CONTEXT_WINDOW_TOKENS, resolveDisplayContextWindow } from "./contextUsage.js";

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
