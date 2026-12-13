import { expect, test } from "bun:test";
import { countTextChangeStats } from "./changeStats.js";

test("counts added, removed, replaced, and unchanged text lines", () => {
  expect(countTextChangeStats("one\ntwo\n", "one\nthree\n")).toEqual({
    added: 1,
    removed: 1,
  });
  expect(countTextChangeStats(null, "new\nline\n")).toEqual({ added: 2, removed: 0 });
  expect(countTextChangeStats("old\n", null)).toEqual({ added: 0, removed: 1 });
  expect(countTextChangeStats("same\r\n", "same\n")).toEqual({ added: 0, removed: 0 });
});

test("skips exact line counts when the diff exceeds its work bound", () => {
  const before = Array.from({ length: 1_001 }, (_, index) => `old-${index}`).join("\n");
  const after = Array.from({ length: 1_001 }, (_, index) => `new-${index}`).join("\n");
  expect(countTextChangeStats(before, after)).toBeUndefined();
});
