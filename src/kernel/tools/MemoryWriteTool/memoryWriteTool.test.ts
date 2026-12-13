import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import { memoryDirectoryFor, readMemory } from "../../context/Memory/memory.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { memoryWrite } from "./memoryWriteTool.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("memory_write stores a validated fact in the requested scope", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-memory-write-"));
  temporaryDirectories.push(workspace);
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "memory-write-test.catalog", version: "1" }) },
      { plugin: memoryWrite, config: { workspaceRoot: workspace } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const result = await catalog.execute(
      "memory_write",
      {
        scope: "project",
        name: "build-preference",
        description: "Build tool choice",
        content: "Use Bun for scripts.",
        type: "feedback",
      },
      { runId: "write-test", sessionId: "write-test" },
      "task",
    );
    const record = await readMemory(
      memoryDirectoryFor("project", workspace),
      "build-preference",
    );

    expect(result.content).toContain("Saved project memory");
    expect(record?.raw).toContain("Use Bun for scripts.");

    const enhanced = await catalog.execute("enhance", {
      tool: "memory_write",
      change: { operation: "set_max_content_characters", value: 3 },
    }, { runId: "write-enhance", sessionId: "write-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "memory_write" }, {
      runId: "write-spec",
      sessionId: "write-spec",
    }, "meta");
    const rejected = await catalog.execute("memory_write", {
      scope: "project",
      name: "short-fact",
      description: "A short fact",
      content: "four",
    }, { runId: "write-limited", sessionId: "write-limited" }, "task");

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxContentCharacters: 3 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("3-character limit");
    expect(await readMemory(memoryDirectoryFor("project", workspace), "short-fact")).toBeNull();
  } finally {
    await runtime.dispose();
  }
});
