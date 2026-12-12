import { expect, test } from "bun:test";
import { readFile, readdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ToolApprovalPolicyToken, ToolCatalogToken } from "@vibeharness/sdk";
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
  const generatedAfter = (await readdir(manifestDirectory))
    .filter((name) => name.startsWith(".vibeharness-runtime-"));
  expect(generatedAfter).toEqual(generatedBefore);
});
