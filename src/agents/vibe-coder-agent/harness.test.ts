import { expect, test } from "bun:test";
import { ToolApprovalPolicyToken, ToolCatalogToken } from "@vibeharness/sdk";
import { createAgentHarness } from "./harness.js";

test("Agent Harness loads its package manifest and gates Git write actions", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const tools = harness.runtime.get(ToolCatalogToken);
    expect(tools.list("task").some((tool) => tool.definition.name === "git")).toBe(true);

    const policy = harness.runtime.get(ToolApprovalPolicyToken);
    const context = { runId: "harness-test", sessionId: "harness-test" };
    for (const tool of ["read", "calculate", "spec"]) {
      expect(await policy.decide({ tool, arguments: {}, context })).toBe("allow");
    }
    expect(await policy.decide({ tool: "write", arguments: { path: "file.txt" }, context })).toBe("deny");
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
});
