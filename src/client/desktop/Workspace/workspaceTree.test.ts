import { expect, test } from "bun:test";
import { workspaceDirectoriesToRefresh, workspaceEntriesForRender } from "./workspaceTree.js";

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

test("workspace refresh never renders stale files from a cached directory listing", () => {
  const staleEntries = [
    { name: "module.ts", path: "src/kernel/context/module.ts", type: "file" as const },
  ];

  expect(workspaceEntriesForRender(staleEntries, true, false)).toEqual([]);
  expect(workspaceEntriesForRender(staleEntries, false, true)).toEqual([]);
  expect(workspaceEntriesForRender(staleEntries, false, false)).toEqual(staleEntries);
});
