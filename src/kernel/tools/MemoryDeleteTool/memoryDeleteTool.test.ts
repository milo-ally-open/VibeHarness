import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import { deleteMemory, memoryDirectoryFor, saveMemory } from "../../context/Memory/memory.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { memoryDelete } from "./memoryDeleteTool.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("EnhanceTool can constrain memory_delete names without deleting a fact", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-memory-delete-program-"));
  temporaryDirectories.push(workspace);
  const directory = memoryDirectoryFor("project", workspace);
  await saveMemory(directory, "obsolete-note", {
    description: "Old decision",
    content: "Keep until the retention policy allows removal.",
  });
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "memory-delete-program.catalog", version: "1" }) },
      { plugin: memoryDelete, config: { workspaceRoot: workspace } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "memory_delete",
      change: { operation: "set_max_name_length", value: 4 },
    }, { runId: "delete-enhance", sessionId: "delete-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "memory_delete" }, {
      runId: "delete-spec",
      sessionId: "delete-spec",
    }, "meta");
    const rejected = await catalog.execute("memory_delete", {
      scope: "project",
      name: "obsolete-note",
    }, { runId: "delete-limited", sessionId: "delete-limited" }, "task");

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxNameLength: 4 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("4-character limit");
    expect(await deleteMemory(directory, "obsolete-note")).toBe(true);
  } finally {
    await runtime.dispose();
  }
});

test("memory_delete removes only the named fact in the requested scope", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-memory-delete-"));
  temporaryDirectories.push(workspace);
  const directory = memoryDirectoryFor("project", workspace);
  await saveMemory(directory, "obsolete-note", {
    description: "Old decision",
    content: "This is no longer valid.",
  });
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "memory-delete-test.catalog", version: "1" }) },
      { plugin: memoryDelete, config: { workspaceRoot: workspace } },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const result = await catalog.execute(
      "memory_delete",
      { scope: "project", name: "obsolete-note" },
      { runId: "delete-test", sessionId: "delete-test" },
      "task",
    );
    expect(result.content).toContain("Deleted project memory");
    expect(await deleteMemory(directory, "obsolete-note")).toBe(false);
  } finally {
    await runtime.dispose();
  }
});
