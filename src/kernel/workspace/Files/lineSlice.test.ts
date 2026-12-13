import { expect, test } from "bun:test";
import { estimateTextTokens } from "../../context/Window/tokenBudget.js";
import { sliceLinesForModel } from "./lineSlice.js";

test("slices numbered lines by token budget and keeps a continuation offset", () => {
  const result = sliceLinesForModel([
    { number: 1, text: "function run() {" },
    { number: 2, text: "  return true;" },
    { number: 3, text: "}" },
    { number: 4, text: "export { run };" },
  ], {
    budgetTokens: 80,
    startLine: 1,
    totalLines: 4,
    cost: estimateTextTokens,
  });

  expect(result.text).toContain("1: function run() {");
  expect(result.text).toContain("4: export { run };");
  expect(result.text).toContain("end of file; 4 lines total");
  expect(estimateTextTokens(result.text)).toBeLessThanOrEqual(80);
});

test("CJK-heavy lines respect token limits and can continue from the next line", () => {
  const result = sliceLinesForModel([
    { number: 7, text: "注释".repeat(500) },
    { number: 8, text: "下一行" },
  ], {
    budgetTokens: 120,
    startLine: 7,
    totalLines: 20,
    cost: estimateTextTokens,
  });

  expect(result.shownLines).toBe(1);
  expect(result.text).toContain("7: ");
  expect(result.text).toContain("line truncated");
  expect(result.text).toContain("use offset=8");
  expect(estimateTextTokens(result.text)).toBeLessThanOrEqual(120);
});

test("returns an explicit past-end note without fabricating a source line", () => {
  const result = sliceLinesForModel([], {
    budgetTokens: 100,
    startLine: 5,
    totalLines: 3,
  });

  expect(result.shownLines).toBe(0);
  expect(result.text).toContain("requested offset=5 is past the end");
});
