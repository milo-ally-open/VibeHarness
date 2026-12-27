import { expect, test } from "bun:test";
import {
  buildWorkspaceTabLabels,
  decodeFolderTreeKey,
  encodeFolderTreeKey,
  workspaceDirectoriesToRefresh,
  workspaceEntriesForRender,
  workspaceMultiDirectoriesToRefresh,
} from "./workspaceTree.js";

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

test("multi-folder tree keys encode and decode equal folder roots and prefixed paths", () => {
  const folders = [
    { id: "fe", alias: "frontend", path: "/repos/frontend" },
    { id: "be", alias: "backend", path: "/repos/backend" },
  ];

  expect(encodeFolderTreeKey("be", "src/index.ts", true)).toBe("be::src/index.ts");
  expect(decodeFolderTreeKey("be::src/index.ts", folders)).toEqual({
    folder: folders[1],
    relPath: "src/index.ts",
  });
  expect(decodeFolderTreeKey("frontend/src/App.tsx", folders)).toEqual({
    folder: folders[0],
    relPath: "src/App.tsx",
  });
  expect(workspaceMultiDirectoriesToRefresh(new Set(["fe::src"]), folders)).toEqual([
    "fe::",
    "be::",
    "fe::src",
  ]);
});

test("tab labels omit redundant folder chips unless filenames collide", () => {
  const folders = [
    { id: "vh", alias: "VibeHarness", path: "/repos/VibeHarness" },
    { id: "sci", alias: "SCI-Skills-3.0.2", path: "/repos/SCI-Skills-3.0.2" },
  ];

  const labels = buildWorkspaceTabLabels([
    "vh::package.json",
    "vh::test/desktop/marketplaceSmoke.ts",
    "vh::src/client/index.ts",
    "vh::src/server/index.ts",
    "sci::package.json",
  ], folders);

  expect(labels.map((item) => ({ name: item.name, disambiguator: item.disambiguator }))).toEqual([
    { name: "package.json", disambiguator: "VibeHarness" },
    { name: "marketplaceSmoke.ts", disambiguator: undefined },
    { name: "index.ts", disambiguator: "client" },
    { name: "index.ts", disambiguator: "server" },
    { name: "package.json", disambiguator: "SCI-Skills-3.0.2" },
  ]);
});
