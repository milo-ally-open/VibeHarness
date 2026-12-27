import { expect, test } from "bun:test";
import { resolveGitFolderSelection } from "./repositorySelection.js";

test("keeps an explicitly selected non-Git folder", () => {
  expect(resolveGitFolderSelection([
    { folderId: "repo", isRepo: true },
    { folderId: "docs", isRepo: false },
  ], "docs")).toBe("docs");
});

test("falls back safely when a folder is removed or the workspace is empty", () => {
  expect(resolveGitFolderSelection([
    { folderId: "docs", isRepo: false },
    { folderId: "repo", isRepo: true },
  ], "removed")).toBe("repo");
  expect(resolveGitFolderSelection([])).toBe("");
});
