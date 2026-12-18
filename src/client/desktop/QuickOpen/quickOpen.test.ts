import { expect, test } from "bun:test";
import { filterQuickOpenFiles, splitQuickOpenPath } from "./quickOpen.js";

test("quick-open prioritizes basename matches then sorts by path", () => {
  expect(filterQuickOpenFiles([
    "docs/guide.md",
    "src/quickOpen.ts",
    "quickOpen.test.ts",
    "src/other.ts",
  ], "quickopen")).toEqual([
    "quickOpen.test.ts",
    "src/quickOpen.ts",
  ]);
});

test("quick-open path splitting accepts native separators", () => {
  expect(splitQuickOpenPath("src\\client\\main.ts")).toEqual({
    directory: "src/client",
    name: "main.ts",
  });
});
