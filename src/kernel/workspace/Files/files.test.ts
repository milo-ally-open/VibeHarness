import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listWorkspaceFilePaths,
  listWorkspaceFiles,
  readWorkspaceFile,
} from "./files.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function makeWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-files-"));
  temporaryDirectories.push(root);
  await mkdir(join(root, "src"));
  await mkdir(join(root, "node_modules"));
  await mkdir(join(root, ".vibeharness-cache"));
  await writeFile(join(root, "src", "main.ts"), "export const answer = 42;\n");
  await writeFile(join(root, "README.md"), "# Workspace\n");
  await writeFile(join(root, ".vibeharness-cache", "pdf.json"), "cached");
  return root;
}

test("workspace browser lists directories first and omits dependency folders", async () => {
  const root = await makeWorkspace();
  const entries = await listWorkspaceFiles(root);

  expect(entries).toEqual([
    { name: "src", path: "src", type: "directory" },
    { name: "README.md", path: "README.md", type: "file" },
  ]);
});

test("quick-open file paths are recursive, sorted, and omit ignored directories", async () => {
  const root = await makeWorkspace();

  expect(await listWorkspaceFilePaths(root)).toEqual([
    "README.md",
    "src/main.ts",
  ]);
});

test("workspace file preview reads text and rejects paths outside the workspace", async () => {
  const root = await makeWorkspace();
  const preview = await readWorkspaceFile(root, "src/main.ts");

  expect(preview.content).toBe("export const answer = 42;\n");
  expect(preview.size).toBeGreaterThan(0);
  await expect(readWorkspaceFile(root, "../secret.txt")).rejects.toThrow("escapes the workspace");
});

test("workspace browser excludes symlinks that resolve outside the workspace", async () => {
  const root = await makeWorkspace();
  const outside = join(tmpdir(), `vibeharness-outside-${crypto.randomUUID()}.txt`);
  temporaryDirectories.push(outside);
  await writeFile(outside, "outside");

  try {
    await symlink(outside, join(root, "outside-link.txt"));
  } catch {
    return;
  }

  const entries = await listWorkspaceFiles(root);
  expect(entries.some((entry) => entry.name === "outside-link.txt")).toBe(false);
  await expect(readWorkspaceFile(root, "outside-link.txt")).rejects.toThrow("escapes the workspace");
});

test("workspace preview rejects files larger than one mebibyte", async () => {
  const root = await makeWorkspace();
  await writeFile(join(root, "large.txt"), "x".repeat(1_048_577));

  await expect(readWorkspaceFile(root, "large.txt")).rejects.toThrow("limited to 1048576 bytes");
});
