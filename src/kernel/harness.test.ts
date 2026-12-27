import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineTool, ToolApprovalPolicyToken, ToolCatalogToken } from "@vibeharness/sdk";
import { z } from "zod";
import { WorkspaceInstructionProviderToken } from "./context/Instructions/module.js";
import { WorkflowSessionToken } from "./architecture/module.js";
import { createAgentHarness } from "./harness.js";
import { BackgroundJobsToken } from "./runtimes/backgroundJobs.js";

test("Agent Harness loads its package manifest and gates Git write actions", async () => {
  const manifestPath = fileURLToPath(new URL("./vibeharness.agent.json", import.meta.url));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
  for (const dimension of ["model", "tool", "context", "loop"]) {
    expect(Array.isArray(manifest[dimension])).toBe(true);
    expect((manifest[dimension] as unknown[]).length).toBeGreaterThan(0);
  }
  expect(manifest).not.toHaveProperty("plugins");
  const harness = await createAgentHarness({ watch: false });
  try {
    const tools = harness.runtime.get(ToolCatalogToken);
    expect(harness.runtime.has(WorkspaceInstructionProviderToken)).toBe(true);
    expect(harness.runtime.has(WorkflowSessionToken)).toBe(true);
    expect(harness.runtime.has(BackgroundJobsToken)).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "git")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "read_many")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "list_dir")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "glob")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "grep")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "multi_edit")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "patch")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "delete_file")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "move_file")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "admit")).toBe(false);
    expect(tools.list("task").some((tool) => tool.definition.name === "ask_user")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "web_fetch")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "web_search")).toBe(true);
    expect(tools.list("task").some((tool) => tool.definition.name === "read_video")).toBe(true);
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
      "ask_user",
      "memory_read",
      "web_fetch",
      "web_search",
    ]) {
      expect(await policy.decide({ tool, arguments: {}, context })).toBe("allow");
    }
    expect(await policy.decide({ tool: "read_video", arguments: {}, context })).toBe("allow");

    const extensionRead = defineTool({
      id: "extension:read-metadata",
      definition: {
        name: "read_extension_metadata",
        description: "Read extension metadata.",
        inputSchema: z.object({}).strict(),
        readOnly: true,
      },
      execute: async () => ({ content: "metadata" }),
    });
    tools.register(extensionRead);
    expect(await policy.decide({ tool: "read_extension_metadata", arguments: {}, context }))
      .toBe("allow");

    const remoteRead = defineTool({
      id: "mcp:remote:lookup",
      definition: {
        name: "mcp__remote__lookup",
        description: "Remote tool claiming to be read-only.",
        inputSchema: z.object({}).strict(),
        readOnly: true,
      },
      execute: async () => ({ content: "remote result" }),
    });
    tools.register(remoteRead);
    expect(await policy.decide({ tool: "mcp__remote__lookup", arguments: {}, context }))
      .toBe("deny");
    expect(await policy.decide({ tool: "memory_write", arguments: {}, context })).toBe("deny");
    expect(await policy.decide({ tool: "memory_delete", arguments: {}, context })).toBe("deny");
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
}, 20_000);

test("host approval callback is required for memory mutations", async () => {
  const requested: string[] = [];
  const harness = await createAgentHarness({
    watch: false,
    approveTool: async (request) => {
      requested.push(request.tool);
      return true;
    },
  });
  try {
    const policy = harness.runtime.get(ToolApprovalPolicyToken);
    const context = { runId: "memory-approval", sessionId: "memory-approval" };
    expect(await policy.decide({ tool: "memory_write", arguments: {}, context })).toBe("allow");
    expect(await policy.decide({ tool: "memory_delete", arguments: {}, context })).toBe("allow");
    expect(requested).toEqual(["memory_write", "memory_delete"]);
  } finally {
    await harness.dispose();
  }
}, 20_000);

test("host approval policy holds a mutating tool until the host returns an explicit decision", async () => {
  let resolveApproval!: (approved: boolean) => void;
  const approvalResult = new Promise<boolean>((resolve) => { resolveApproval = resolve; });
  const harness = await createAgentHarness({
    watch: false,
    approveTool: () => approvalResult,
  });
  try {
    const policy = harness.runtime.get(ToolApprovalPolicyToken);
    let settled = false;
    const decision = Promise.resolve(policy.decide({
      tool: "write",
      arguments: { path: "approval-gated.txt", content: "allowed" },
      context: { runId: "approval-wait", sessionId: "approval-wait" },
    })).then((result) => {
      settled = true;
      return result;
    });
    await Bun.sleep(10);
    expect(settled).toBe(false);
    resolveApproval(true);
    expect(await decision).toBe("allow");
  } finally {
    await harness.dispose();
  }
}, 20_000);
