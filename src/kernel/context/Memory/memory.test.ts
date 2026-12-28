import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MEMORY_INDEX_NAME,
  MEMORY_INDEX_CONTEXT_BUDGET_CHARS,
  clearMemories,
  deleteMemory,
  isValidMemoryName,
  listMemories,
  listMemoryItems,
  loadMemorySection,
  memoryDirectoryFor,
  parseMemoryFile,
  parseMemoryIndexLine,
  readMemory,
  renderIndexEntry,
  resolveMemoryDirectory,
  saveMemory,
  writeMemoryFile,
} from "./memory.js";
import { buildWorkspaceFolderEntries } from "../../workspace/Folders/workspaceFolders.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function makeDirectory(prefix = "vibeharness-memory-"): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(path);
  return path;
}

async function readIndex(directory: string): Promise<string> {
  return readFile(join(directory, MEMORY_INDEX_NAME), "utf8");
}

test("concurrent memory directory creation tolerates another server creating it first", async () => {
  const root = await makeDirectory();
  const directories = await Promise.all(Array.from({ length: 12 }, () =>
    resolveMemoryDirectory("user", root, root, true)));
  expect(directories.every((directory) => directory === join(root, ".vibeharness", "memory"))).toBe(true);
});

test("memory names use lowercase kebab-case and avoid the index collision", () => {
  expect(isValidMemoryName("docker-cli")).toBe(true);
  expect(isValidMemoryName("a")).toBe(true);
  expect(isValidMemoryName("build2")).toBe(true);
  for (const name of ["Memory", "memory", "../evil", "a/b", "UPPER", "-abc", "abc-", ""]) {
    expect(isValidMemoryName(name)).toBe(false);
  }
  expect(isValidMemoryName("x".repeat(65))).toBe(false);
});

test("memory index parses canonical and hand-written entries", () => {
  expect(parseMemoryIndexLine("- [docker-cli](docker-cli.md) — Docker commands")).toEqual({
    name: "docker-cli",
    description: "Docker commands",
  });
  expect(parseMemoryIndexLine("- docker-cli — Docker commands")).toEqual({
    name: "docker-cli",
    description: "Docker commands",
  });
  expect(parseMemoryIndexLine("- [x](docker-cli.md)")).toEqual({
    name: "docker-cli",
    description: "",
  });
  expect(parseMemoryIndexLine("# Memory index")).toBeNull();
  expect(renderIndexEntry({ name: "a", description: "" })).toBe("- [a](a.md)");
});

test("memory file frontmatter supports quoted, CRLF and typed values", () => {
  expect(parseMemoryFile('---\r\ndescription: "a: b"\r\ntype: feedback\r\ncreated: 2026-01-01\r\n---\r\nbody'))
    .toEqual({ description: "a: b", created: "2026-01-01", type: "feedback" });
  expect(parseMemoryFile("---\ntype: unsupported\n---\nbody").type).toBeNull();
  expect(parseMemoryFile("plain body")).toEqual({
    description: null,
    created: null,
    type: null,
  });
});

test("user and project memory use separate VibeHarness-owned roots", () => {
  expect(memoryDirectoryFor("user", "/workspace", "/home/test"))
    .toBe(join("/home/test", ".vibeharness", "memory"));
  expect(memoryDirectoryFor("project", "/workspace", "/home/test"))
    .toBe(join("/workspace", ".vibeharness", "memory"));
});

test("project memory storage rejects a VibeHarness directory symlink", async () => {
  const workspace = await makeDirectory("vibeharness-memory-workspace-");
  const outside = await makeDirectory("vibeharness-memory-outside-");
  try {
    await symlink(outside, join(workspace, ".vibeharness"), "junction");
  } catch {
    return;
  }

  await expect(resolveMemoryDirectory("project", workspace, undefined, true))
    .rejects.toThrow("symbolic links");
  expect(await readdir(outside)).toEqual([]);
});

test("saving a memory creates its fact file and index entry", async () => {
  const directory = await makeDirectory();
  const result = await saveMemory(directory, "docker-cli", {
    description: "Docker commands",
    content: "Prefer docker compose over docker run.",
    type: "user",
  });
  const record = await readMemory(directory, "docker-cli");

  expect(result.existed).toBe(false);
  expect(record?.description).toBe("Docker commands");
  expect(record?.created).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(parseMemoryFile(record!.raw).type).toBe("user");
  expect(record?.raw).toContain("docker compose");
  expect(await readIndex(directory)).toContain(
    "- [docker-cli](docker-cli.md) — Docker commands",
  );
  expect(await listMemories(directory)).toEqual([
    { name: "docker-cli", description: "Docker commands" },
  ]);
});

test("updates preserve creation date and a previous type when omitted", async () => {
  const directory = await makeDirectory();
  await saveMemory(directory, "package-manager", {
    description: "Use Bun",
    content: "Version one.",
    type: "feedback",
  });
  const first = await readMemory(directory, "package-manager");
  const result = await saveMemory(directory, "package-manager", {
    description: "Prefer Bun workspaces",
    content: "Version two.",
  });
  const second = await readMemory(directory, "package-manager");

  expect(result.existed).toBe(true);
  expect(second?.created).toBe(first?.created);
  expect(parseMemoryFile(second!.raw).type).toBe("feedback");
  expect((await readIndex(directory)).match(/\[package-manager\]/g)).toHaveLength(1);
});

test("index maintenance preserves notes and merges hand-added fact files", async () => {
  const directory = await makeDirectory();
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, MEMORY_INDEX_NAME), [
    "# Project memory",
    "",
    "- [indexed](indexed.md) — Existing fact",
    "",
    "A note written by a person.",
    "",
  ].join("\n"));
  await writeFile(join(directory, "indexed.md"), "Existing fact body.");
  await writeFile(join(directory, "hand-added.md"), "Hand-added body.");

  expect((await listMemories(directory)).map((entry) => entry.name))
    .toEqual(["indexed", "hand-added"]);
  await saveMemory(directory, "hand-added", {
    description: "Registered by save",
    content: "Updated body.",
  });
  const index = await readIndex(directory);
  expect(index).toContain("# Project memory");
  expect(index).toContain("A note written by a person.");
  expect(index).toContain("- [hand-added](hand-added.md) — Registered by save");
  expect(index.indexOf("[indexed]")).toBeLessThan(index.indexOf("[hand-added]"));
});

test("multiline descriptions are flattened in the generated index", async () => {
  const directory = await makeDirectory();
  await saveMemory(directory, "multiline", {
    description: "First line\nSecond line",
    content: "Fact.",
  });
  expect(await readIndex(directory)).toContain(
    "- [multiline](multiline.md) — First line Second line",
  );
});

test("memory listing includes metadata and tolerates broken index entries", async () => {
  const directory = await makeDirectory();
  await saveMemory(directory, "known", { description: "Known fact", content: "Body." });
  await writeFile(join(directory, MEMORY_INDEX_NAME), [
    "- [missing](missing.md) — Missing file",
    "- [known](known.md) — Known fact",
  ].join("\n"));

  expect(await listMemoryItems(directory)).toEqual([
    expect.objectContaining({ name: "missing", description: "Missing file", mtime: null }),
    expect.objectContaining({ name: "known", created: expect.any(String), mtime: expect.any(String) }),
  ]);
});

test("deleting and clearing memories update only recognized entries", async () => {
  const directory = await makeDirectory();
  await saveMemory(directory, "gone", { description: "Temporary", content: "Fact." });
  expect(await deleteMemory(directory, "gone")).toBe(true);
  expect(await readMemory(directory, "gone")).toBeNull();
  expect(await readIndex(directory)).not.toContain("[gone]");
  expect(await deleteMemory(directory, "gone")).toBe(false);

  await saveMemory(directory, "one", { description: "One", content: "One." });
  await saveMemory(directory, "two", { description: "Two", content: "Two." });
  await writeFile(join(directory, "notes.txt"), "Keep this file.");
  expect(await clearMemories(directory)).toBe(2);
  expect(await listMemories(directory)).toEqual([]);
  await expect(readIndex(directory)).rejects.toThrow();
  expect(await readFile(join(directory, "notes.txt"), "utf8")).toBe("Keep this file.");
});

test("invalid names cannot become paths and symlinked fact files stay unreadable", async () => {
  const directory = await makeDirectory();
  await expect(saveMemory(directory, "../escape", {
    description: "Invalid",
    content: "No write.",
  })).rejects.toThrow("Invalid memory name");
  await expect(writeMemoryFile(directory, "Memory", "raw"))
    .rejects.toThrow("Invalid memory name");

  const outside = await makeDirectory("vibeharness-memory-outside-");
  await writeFile(join(outside, "secret.md"), "Do not read this.");
  try {
    await symlink(join(outside, "secret.md"), join(directory, "secret.md"));
  } catch {
    return;
  }
  expect(await readMemory(directory, "secret")).toBeNull();
  expect(await listMemories(directory)).toEqual([]);
});

test("memory instructions explain the feature on a cold start", async () => {
  const workspace = await makeDirectory("vibeharness-memory-workspace-");
  const home = await makeDirectory("vibeharness-memory-home-");
  const section = await loadMemorySection(workspace, home);
  expect(section).toContain("## Memory");
  expect(section).toContain("memory_write");
  expect(section).not.toContain("### User memory");
});

test("memory instructions include both scopes and bound large indexes", async () => {
  const workspace = await makeDirectory("vibeharness-memory-workspace-");
  const home = await makeDirectory("vibeharness-memory-home-");
  await saveMemory(memoryDirectoryFor("user", workspace, home), "user-pref", {
    description: "User preference",
    content: "User-level fact.",
  });
  await saveMemory(memoryDirectoryFor("project", workspace, home), "project-fact", {
    description: "Project fact",
    content: "Project-level fact.",
  });
  const section = await loadMemorySection(workspace, home);
  expect(section).toContain("### User memory (cross-project)");
  expect(section).toContain("[user-pref](user-pref.md) — User preference");
  expect(section).toContain("### Project memory (this workspace)");
  expect(section.indexOf("User memory")).toBeLessThan(section.indexOf("Project memory"));

  const largeDirectory = memoryDirectoryFor("user", workspace, home);
  for (let index = 0; index < 40; index += 1) {
    await saveMemory(largeDirectory, `fact-${index}`, {
      description: `${index}-${"x".repeat(150)}`,
      content: "A fact.",
    });
  }
  const largeSection = await loadMemorySection(workspace, home);
  const indexStart = largeSection.indexOf("\n\n### User memory");
  const indexContext = largeSection.slice(indexStart + 2);
  expect(indexContext).toContain("[memory index truncated]");
  expect(indexContext.length).toBeLessThanOrEqual(MEMORY_INDEX_CONTEXT_BUDGET_CHARS);
});

test("multi-folder memory indexes share one budget with stable scope priority", async () => {
  const firstWorkspace = await makeDirectory("vibeharness-memory-first-");
  const secondWorkspace = await makeDirectory("vibeharness-memory-second-");
  const thirdWorkspace = await makeDirectory("vibeharness-memory-third-");
  const home = await makeDirectory("vibeharness-memory-home-");
  const folders = buildWorkspaceFolderEntries([
    { id: "first", alias: "first", path: firstWorkspace },
    { id: "second", alias: "second", path: secondWorkspace },
    { id: "third", alias: "third", path: thirdWorkspace },
  ]);
  const scopeDirectories = [
    memoryDirectoryFor("user", firstWorkspace, home),
    ...folders.map((folder) => memoryDirectoryFor("project", folder.path, home)),
  ];
  const scopeNames = ["user", "first", "second", "third"];
  for (let scopeIndex = 0; scopeIndex < scopeDirectories.length; scopeIndex += 1) {
    for (let entryIndex = 0; entryIndex < 7; entryIndex += 1) {
      await saveMemory(scopeDirectories[scopeIndex]!, `${scopeNames[scopeIndex]}-${entryIndex}`, {
        description: "x".repeat(170),
        content: "A fact.",
      });
    }
  }

  const section = await loadMemorySection(folders, home);
  const indexStart = section.indexOf("\n\n### User memory");
  const indexContext = section.slice(indexStart + 2);
  expect(indexContext.length).toBeLessThanOrEqual(MEMORY_INDEX_CONTEXT_BUDGET_CHARS);
  expect(indexContext).toContain("### User memory (cross-project)");
  expect(indexContext).toContain("### Project memory (first)");
  expect(indexContext.indexOf("### User memory")).toBeLessThan(
    indexContext.indexOf("### Project memory (first)"),
  );
  expect(indexContext).toContain("[user-0](user-0.md)");
  expect(indexContext).toContain("[first-0](first-0.md)");
  expect(indexContext).toContain("[memory index truncated]");
  expect(indexContext.split("\n").every((line) =>
    line === ""
    || line.startsWith("### ")
    || line.startsWith("- [")
    || line.startsWith("... [memory index truncated]"),
  )).toBe(true);
});
