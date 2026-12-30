import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchWorkspacePaths, searchWorkspaceSnapshot } from "./workspaceSearch.js";

const roots: string[] = [];
async function root() {
  const path = await mkdtemp(join(tmpdir(), "vibeharness-search-"));
  roots.push(path);
  return path;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

test("searches nested files and directories by fuzzy name and path", async () => {
  const path = await root();
  await mkdir(join(path, "src", "reports"), { recursive: true });
  await mkdir(join(path, "node_modules"));
  await mkdir(join(path, ".git"));
  await writeFile(join(path, "src", "reports", "quarterly.xlsx"), "");
  await writeFile(join(path, "node_modules", "hidden.ts"), "");
  await writeFile(join(path, ".git", "internal.ts"), "");
  const folders = [{ id: "a", alias: "project", path }];
  expect(await searchWorkspacePaths(folders, "qtrly.xlsx")).toMatchObject([
    { path: "src/reports/quarterly.xlsx", type: "file", folderId: "a" },
  ]);
  expect(await searchWorkspacePaths(folders, "reports")).toMatchObject([
    { path: "src/reports", type: "directory" }, { path: "src/reports/quarterly.xlsx", type: "file" },
  ]);
  expect(await searchWorkspacePaths(folders, "hidden.ts")).toMatchObject([{ path: "node_modules/hidden.ts" }]);
  expect(await searchWorkspacePaths(folders, "internal.ts")).toEqual([]);
  expect(await searchWorkspacePaths(folders, "qtrly.xlsx", 1)).toMatchObject([{ path: "src/reports/quarterly.xlsx" }]);
});

test("preserves aliases for multiple workspace roots", async () => {
  const a = await root();
  const b = await root();
  await Promise.all([writeFile(join(a, "readme.md"), ""), writeFile(join(b, "readme.md"), "")]);
  const results = await searchWorkspacePaths([{ id: "a", alias: "first", path: a }, { id: "b", alias: "second", path: b }], "readme");
  expect(results.map((entry) => entry.displayPath)).toEqual(["first/readme.md", "second/readme.md"]);
});

test("searches beyond the cached index limit", async () => {
  const path = await root();
  await mkdir(join(path, "nested"));
  await writeFile(join(path, "first.txt"), "");
  await writeFile(join(path, "nested", "target.xlsx"), "");
  const folders = [{ id: "a", alias: "project", path }];
  expect(await searchWorkspacePaths(folders, "target.xlsx", 1)).toMatchObject([
    { path: "nested/target.xlsx", type: "file" },
  ]);
});

test("briefly caches overflow scans for repeated composer polls", async () => {
  const path = await root();
  const target = join(path, "only-overflow-target.txt");
  await Promise.all([
    writeFile(target, ""),
    writeFile(join(path, "filler.txt"), ""),
  ]);
  const folders = [{ id: "a", alias: "project", path }];

  expect(await searchWorkspacePaths(folders, "only-overflow-target", 1)).toMatchObject([
    { path: "only-overflow-target.txt" },
  ]);
  await unlink(target);
  expect(await searchWorkspacePaths(folders, "only-overflow-target", 1)).toMatchObject([
    { path: "only-overflow-target.txt" },
  ]);

  await new Promise((resolve) => setTimeout(resolve, 1_050));
  expect(await searchWorkspacePaths(folders, "only-overflow-target", 1)).toEqual([]);
});

test("cancelling one composer search keeps a shared overflow scan alive for its other subscriber", async () => {
  const path = await root();
  await Promise.all([
    writeFile(join(path, "first-entry.txt"), ""),
    writeFile(join(path, "overflow-target.txt"), ""),
  ]);
  const folders = [{ id: "a", alias: "project", path }];
  let indexing = true;
  for (let attempt = 0; indexing && attempt < 20; attempt += 1) {
    ({ indexing } = await searchWorkspaceSnapshot(folders, "", { indexLimit: 1 }));
    if (indexing) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  expect(indexing).toBe(false);

  const cancelled = new AbortController();
  const first = searchWorkspaceSnapshot(folders, "overflow-target", { indexLimit: 1, signal: cancelled.signal });
  const second = searchWorkspaceSnapshot(folders, "overflow-target", { indexLimit: 1 });
  cancelled.abort(new DOMException("Superseded composer query.", "AbortError"));

  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect((await second).entries).toMatchObject([{ path: "overflow-target.txt", type: "file" }]);
});
