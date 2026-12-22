import { expect, test } from "bun:test";
import { workspaceDirectoriesToRefresh } from "./workspaceTree.js";

test("workspace refresh includes expanded nested directories so removed entries disappear", () => {
  expect(workspaceDirectoriesToRefresh(new Set([
    "src",
    "src/kernel",
    "src/kernel/context",
  ]))).toEqual([
    "",
    "src",
    "src/kernel",
    "src/kernel/context",
  ]);
});
