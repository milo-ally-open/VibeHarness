import { expect, test } from "bun:test";
import { readFile, readdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ToolApprovalPolicyToken, ToolCatalogToken } from "@vibeharness/sdk";
import { WorkspaceInstructionProviderToken } from "./context/Instructions/module.js";
import { WorkflowSessionToken } from "./architecture/module.js";
import { createAgentHarness } from "./harness.js";

test("Agent Harness loads its package manifest and gates Git write actions", async () => {
  const manifestPath = fileURLToPath(new URL("./vibeharness.agent.json", import.meta.url));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
  for (const dimension of ["model", "tool", "context", "loop"]) {
    expect(Array.isArray(manifest[dimension])).toBe(true);
    expect((manifest[dimension] as unknown[]).length).toBeGreaterThan(0);
  }
  expect(manifest).not.toHaveProperty("plugins");
  const manifestDirectory = dirname(manifestPath);
  const generatedBefore = (await readdir(manifestDirectory))
    .filter((name) => name.startsWith(".vibeharness-runtime-"));
  const harness = await createAgentHarness({ watch: false });
  try {
    const tools = harness.runtime.get(ToolCatalogToken);
    expect(harness.runtime.has(WorkspaceInstructionProviderToken)).toBe(true);
    expect(harness.runtime.has(WorkflowSessionToken)).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "git")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "read_many")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "list_dir")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "glob")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "grep")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "multi_edit")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "patch")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "delete_file")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "move_file")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "admit")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "ask_user")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "web_fetch")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "web_search")).toBe(true);
    expect(tools.list("task").find((tool) => tool.definition.name === "web_search")?.definition)
      .toMatchObject({ readOnly: true, parallelSafe: true });
    expect(tools.list("task").find((tool) => tool.definition.name === "web_fetch")?.definition)
      .toMatchObject({ readOnly: true, parallelSafe: true });
    for (const tool of ["memory_read", "memory_write", "memory_delete"]) {
      expect(tools.list("task").some((item) => item.definition.name === tool)).toBe(true);
    }

    const policy = harness.runtime.get(ToolApprovalPolicyToken);
    const context = { runId: "harness-test", sessionId: "harness-test" };
    for (const tool of [
      "read",
      "read_many",
      "list_dir",
      "glob",
      "grep",
      "calculate",
      "spec",
      "admit",
      "ask_user",
      "memory_read",
      "memory_write",
      "memory_delete",
      "web_fetch",
      "web_search",
    ]) {
      expect(await policy.decide({ tool, arguments: {}, context })).toBe("allow");
    }
    expect(await policy.decide({
      tool: "enhance",
      arguments: {
        tool: "calculate",
        change: { operation: "set_max_expression_length", value: 100 },
      },
      context,
    })).toBe("deny");
    expect(await policy.decide({ tool: "write", arguments: { path: "file.txt" }, context })).toBe("deny");
    expect(await policy.decide({ tool: "patch", arguments: { patch: "" }, context })).toBe("deny");
    expect(await policy.decide({ tool: "delete_file", arguments: { path: "file.txt" }, context }))
      .toBe("deny");
    expect(await policy.decide({ tool: "move_file", arguments: { from: "a", to: "b" }, context }))
      .toBe("deny");
    expect(await policy.decide({
      tool: "multi_edit",
      arguments: { edits: [] },
      context,
    })).toBe("deny");
    expect(await policy.decide({
      tool: "git",
      arguments: { action: "status" },
      context,
    })).toBe("allow");
    expect(await policy.decide({
      tool: "git",
      arguments: { action: "commit", message: "test" },
      context,
    })).toBe("deny");
  } finally {
    await harness.dispose();
  }
  const generatedAfter = (await readdir(manifestDirectory))
    .filter((name) => name.startsWith(".vibeharness-runtime-"));
  expect(generatedAfter).toEqual(generatedBefore);
});
