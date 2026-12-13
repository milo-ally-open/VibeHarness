import { expect, test } from "bun:test";
import { ToolCatalogToken, ToolApprovalPolicyToken } from "@vibeharness/sdk";
import { createAgentHarness } from "../../harness.js";

test("enhance requires host approval and activates only validated ToolProgram changes", async () => {
  const approvalRequests: string[] = [];
  const harness = await createAgentHarness({
    watch: false,
    approveTool: async ({ tool }) => {
      approvalRequests.push(tool);
      return tool === "enhance";
    },
  });
  try {
    const catalog = harness.runtime.get(ToolCatalogToken);
    const policy = harness.runtime.get(ToolApprovalPolicyToken);
    const context = { runId: "enhance-test", sessionId: "enhance-test" };
    const expression = `${"1".repeat(51)}+${"1".repeat(49)}`;

    expect(await policy.decide({
      tool: "enhance",
      arguments: { tool: "calculate", change: { operation: "set_max_expression_length", value: 100 } },
      context,
    })).toBe("allow");
    expect(approvalRequests).toEqual(["enhance"]);

    const before = await catalog.execute(
      "calculate",
      { expression },
      context,
      "task",
    );
    expect(before.isError).not.toBe(true);

    const applied = await catalog.execute(
      "enhance",
      {
        tool: "calculate",
        change: { operation: "set_max_expression_length", value: 100 },
      },
      context,
      "meta",
    );
    expect(applied.isError).not.toBe(true);
    expect(JSON.parse(applied.content)).toMatchObject({
      toolId: "calculate",
      version: expect.any(String),
      committed: true,
    });

    const after = await catalog.execute(
      "calculate",
      { expression },
      context,
      "task",
    );
    expect(after.isError).toBe(true);
    expect(after.content).toContain("100-character limit");

    const rejected = await catalog.execute(
      "enhance",
      {
        tool: "calculate",
        change: { operation: "set_max_expression_length", value: 99 },
      },
      context,
      "meta",
    );
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("Candidate rejected");

    const unchanged = await catalog.execute(
      "calculate",
      { expression: "1".repeat(101) },
      context,
      "task",
    );
    expect(unchanged.isError).toBe(true);
    expect(unchanged.content).toContain("100-character limit");
  } finally {
    const catalog = harness.runtime.get(ToolCatalogToken);
    await catalog.execute(
      "enhance",
      {
        tool: "calculate",
        change: { operation: "set_max_expression_length", value: 400 },
      },
      { runId: "enhance-test-cleanup", sessionId: "enhance-test-cleanup" },
      "meta",
    );
    await harness.dispose();
  }
});
