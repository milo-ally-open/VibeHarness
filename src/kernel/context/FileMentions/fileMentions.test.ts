import { afterEach, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateTextTokens } from "../Window/tokenBudget.js";
import { buildFileMentionContext, extractFileMentions } from "./fileMentions.js";
import { buildWorkspaceFolderEntries } from "../../workspace/Folders/workspaceFolders.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })));
});

async function makeWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mentions-"));
  temporaryDirectories.push(root);
  return root;
}

async function makePosixBackslashWorkspace() {
  const root = await makeWorkspace();
  const first = join(root, "first");
  const second = join(root, "second");
  await mkdir(first);
  await mkdir(second);
  await writeFile(join(first, String.raw`a\b.txt`), "POSIX filename", "utf8");
  return { first, folders: buildWorkspaceFolderEntries([
    { path: first, alias: "one" }, { path: second, alias: "two" },
  ]) };
}

it("extracts quoted and bare mentions without duplicates or email matches", () => {
  expect(extractFileMentions('Review @src/app.ts and @"docs/agent notes.md"; @src/app.ts me@example.com'))
    .toEqual(["src/app.ts", "docs/agent notes.md"]);
});

it("decodes escaped quotes and backslashes in quoted workspace mentions", () => {
  expect(extractFileMentions(String.raw`Read @"folder/a\"b\\c.md"`))
    .toEqual([String.raw`folder/a"b\c.md`]);
});

it("reads a POSIX filename containing a double quote from an escaped mention", async () => {
  if (process.platform === "win32") return;
  const workspace = await makeWorkspace();
  await writeFile(join(workspace, 'a"b.txt'), "quoted POSIX filename", "utf8");
  const message = String.raw`Read @"a\"b.txt"`;

  expect(extractFileMentions(message)).toEqual(['a"b.txt']);
  expect(await buildFileMentionContext(workspace, message)).toContain("quoted POSIX filename");
});

it("reads a POSIX filename containing a backslash in one workspace", async () => {
  if (process.platform === "win32") return;
  const { first } = await makePosixBackslashWorkspace();
  const message = String.raw`Read @"a\\b.txt"`;
  expect(extractFileMentions(message)).toEqual([String.raw`a\b.txt`]);
  expect(await readFile(join(first, String.raw`a\b.txt`), "utf8")).toBe("POSIX filename");
  const context = await buildFileMentionContext(first, message);
  expect(context).toContain("POSIX filename");
});

it("resolves POSIX backslash filenames through a multi-workspace alias", async () => {
  if (process.platform === "win32") return;
  const { folders } = await makePosixBackslashWorkspace();
  const message = String.raw`Read @"one/a\\b.txt"`;
  expect(extractFileMentions(message)).toEqual([String.raw`one/a\b.txt`]);
  const context = await buildFileMentionContext(folders, message);

  expect(context).toContain("POSIX filename");
});

it("preserves POSIX backslash filenames through safe symlinks and rejects escapes", async () => {
  if (process.platform === "win32") return;
  const root = await makeWorkspace();
  const workspace = join(root, "workspace");
  const internal = join(workspace, "internal");
  const external = join(root, "external");
  await mkdir(internal, { recursive: true });
  await mkdir(external);
  await writeFile(join(internal, String.raw`a\b.txt`), "inside workspace", "utf8");
  await writeFile(join(external, String.raw`a\b.txt`), "outside workspace", "utf8");
  await symlink(internal, join(workspace, "inside"));
  await symlink(external, join(workspace, "outside"));

  const allowed = await buildFileMentionContext(workspace, String.raw`Read @"inside/a\\b.txt"`);
  const denied = await buildFileMentionContext(workspace, String.raw`Read @"outside/a\\b.txt"`);
  expect(allowed).toContain("inside workspace");
  expect(denied).toBeUndefined();
});

it("adds bounded, line-numbered file content to the model context", async () => {
  const workspace = await makeWorkspace();
  const lines = Array.from({ length: 450 }, (_, index) => `value ${index + 1}`);
  await writeFile(join(workspace, "large.txt"), lines.join("\n"), "utf8");

  const context = await buildFileMentionContext(workspace, "Please inspect @large.txt");

  expect(context).toContain("The user referenced these workspace files");
  expect(context).toContain("1: value 1");
  expect(context).toContain("400: value 400");
  expect(context).toContain("50 more lines of 450; use offset=401");
  expect(context).not.toContain("450: value 450");
});

it("uses the shared token budget for CJK-heavy file mentions", async () => {
  const workspace = await makeWorkspace();
  await writeFile(join(workspace, "chinese.txt"), "中文内容".repeat(10_000), "utf8");

  const context = await buildFileMentionContext(workspace, "Please inspect @chinese.txt");

  expect(context).toContain("1: ");
  expect(context).toContain("line truncated");
  expect(estimateTextTokens(context ?? "")).toBeLessThanOrEqual(5_100);
});

it("keeps paths inside the workspace and skips binary files", async () => {
  const root = await makeWorkspace();
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  await writeFile(join(root, "secret.txt"), "secret", "utf8");
  await writeFile(join(workspace, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const escaped = await buildFileMentionContext(workspace, "@../secret.txt");
  expect(escaped).toBeUndefined();

  const binary = await buildFileMentionContext(workspace, "@image.png");
  expect(binary).toContain('Image file (4 bytes). Use read with modality="image" to inspect it');
  expect(binary).not.toContain("secret");
});

it("routes supported AVIF and TIFF mentions to the multimodal read tool", async () => {
  const workspace = await makeWorkspace();
  await writeFile(join(workspace, "cover.avif"), Buffer.from([0x00, 0x01]));
  await writeFile(join(workspace, "scan.tif"), Buffer.from([0x00, 0x01]));

  const context = await buildFileMentionContext(workspace, "Inspect @cover.avif and @scan.tif");

  expect(context).toContain('@cover.avif\nImage file (2 bytes). Use read with modality="image" to inspect it');
  expect(context).toContain('@scan.tif\nImage file (2 bytes). Use read with modality="image" to inspect it');
});

it("shows a bounded tree for a mentioned directory while ignoring .vibeharness and node_modules", async () => {
  const workspace = await makeWorkspace();
  await mkdir(join(workspace, "src"));
  await mkdir(join(workspace, "node_modules"));
  await mkdir(join(workspace, ".vibeharness", "harness"), { recursive: true });
  await writeFile(join(workspace, "src", "main.ts"), "export {};", "utf8");
  await writeFile(join(workspace, "node_modules", "ignored.js"), "ignored", "utf8");
  await writeFile(join(workspace, ".vibeharness", "harness", "standard.json"), "{}", "utf8");

  const context = await buildFileMentionContext(workspace, "Inspect @.");

  expect(context).toContain("main.ts");
  expect(context).not.toContain("ignored.js");
  expect(context).not.toContain("standard.json");
});

it("rejects a symlink that resolves outside the workspace", async () => {
  const root = await makeWorkspace();
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  await writeFile(join(root, "outside.ts"), "outside", "utf8");
  await symlink(join(root, "outside.ts"), join(workspace, "escape.ts"));

  const context = await buildFileMentionContext(workspace, "@escape.ts");
  expect(context).toBeUndefined();
});
