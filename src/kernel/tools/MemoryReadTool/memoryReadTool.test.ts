import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import { memoryDirectoryFor, saveMemory } from "../../context/Memory/memory.js";
import { MemorySettingsServiceToken, memorySettings } from "../../context/Memory/memorySettings.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { memoryDelete } from "../MemoryDeleteTool/memoryDeleteTool.js";
import { memoryRead } from "./memoryReadTool.js";
import { memoryWrite } from "../MemoryWriteTool/memoryWriteTool.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("the global memory setting removes all memory operations from the active tool catalog", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-memory-disabled-"));
  temporaryDirectories.push(workspace);
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "memory-settings-test.catalog", version: "1" }) },
      { plugin: memorySettings, config: { enabled: false, autoExtract: true } },
      { plugin: memoryRead, config: { workspaceRoot: workspace } },
      { plugin: memoryWrite, config: { workspaceRoot: workspace } },
      { plugin: memoryDelete, config: { workspaceRoot: workspace } },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    expect(catalog.list("task").map((tool) => tool.definition.name)).not.toContain("memory_read");
    expect(catalog.list("task").map((tool) => tool.definition.name)).not.toContain("memory_write");
    expect(catalog.list("task").map((tool) => tool.definition.name)).not.toContain("memory_delete");

    runtime.get(MemorySettingsServiceToken).setSettings({ enabled: true, autoExtract: false });
    const names = catalog.list("task").map((tool) => tool.definition.name);
    expect(names).toContain("memory_read");
    expect(names).toContain("memory_write");
    expect(names).toContain("memory_delete");
  } finally {
    await runtime.dispose();
  }
});

test("memory_read returns the selected fact without crossing scopes", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-memory-read-"));
  temporaryDirectories.push(workspace);
  await saveMemory(memoryDirectoryFor("project", workspace), "coding-style", {
    description: "Project style",
    content: "Use explicit types.",
  });
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "memory-read-test.catalog", version: "1" }) },
      { plugin: memoryRead, config: { workspaceRoot: workspace } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const result = await catalog.execute(
      "memory_read",
      { scope: "project", name: "coding-style" },
      { runId: "read-test", sessionId: "read-test" },
      "task",
    );
    expect(result.content).toContain("Use explicit types.");
    const missing = await catalog.execute(
      "memory_read",
      { scope: "user", name: "coding-style" },
      { runId: "read-test", sessionId: "read-test" },
      "task",
    );
    expect(missing.isError).toBe(true);

    const enhanced = await catalog.execute("enhance", {
      tool: "memory_read",
      change: { operation: "set_max_content_characters", value: 5 },
    }, { runId: "read-enhance", sessionId: "read-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "memory_read" }, {
      runId: "read-spec",
      sessionId: "read-spec",
    }, "meta");
    const shortened = await catalog.execute("memory_read", {
      scope: "project",
      name: "coding-style",
    }, { runId: "read-short", sessionId: "read-short" }, "task");

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxContentCharacters: 5 },
    });
    expect(shortened.content).toContain("truncated at 5 characters");
  } finally {
    await runtime.dispose();
  }
});
