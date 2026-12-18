import { expect, test } from "bun:test";
import { SessionStoreToken, ToolCatalogToken } from "@vibeharness/sdk";
import { createAgentHarness } from "../../harness.js";

test("update_plan publishes an ordered checklist on the session meta surface", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const catalog = harness.runtime.get(ToolCatalogToken);
    expect(catalog.list("meta").map((tool) => tool.definition.name)).toContain("update_plan");
    expect(catalog.list("task").map((tool) => tool.definition.name)).not.toContain("update_plan");

    const result = await catalog.execute("update_plan", {
      explanation: "Starting with the reproduction.",
      steps: [
        { title: "Reproduce the issue", status: "in_progress" },
        { title: "Add a regression test", status: "pending" },
      ],
    }, { runId: "plan-run", sessionId: "plan-session" }, "meta");

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("Starting with the reproduction.");
    expect(result.content).toContain("[>] Reproduce the issue (in_progress)");
    expect(result.content).toContain("[ ] Add a regression test (pending)");
    expect((await harness.runtime.get(SessionStoreToken).get("plan-session"))?.plan).toEqual({
      steps: [
        { title: "Reproduce the issue", status: "in_progress" },
        { title: "Add a regression test", status: "pending" },
      ],
      explanation: "Starting with the reproduction.",
    });
  } finally {
    await harness.dispose();
  }
});

test("update_plan rejects multiple active steps", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const catalog = harness.runtime.get(ToolCatalogToken);
    const result = await catalog.execute("update_plan", {
      steps: [
        { title: "First", status: "in_progress" },
        { title: "Second", status: "in_progress" },
      ],
    }, { runId: "plan-run", sessionId: "plan-session" }, "meta");
    expect(result.isError).toBe(true);
    expect(result.content).toContain("Only one step may be in_progress at a time");
  } finally {
    await harness.dispose();
  }
});

test("update_plan accepts detailed checklists beyond the former twelve-step cap", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const catalog = harness.runtime.get(ToolCatalogToken);
    const steps = Array.from({ length: 24 }, (_, index) => ({
      title: `Step ${index + 1}`,
      status: index === 0 ? "in_progress" as const : "pending" as const,
    }));
    const result = await catalog.execute("update_plan", { steps }, {
      runId: "plan-run",
      sessionId: "plan-session",
    }, "meta");
    expect(result.isError).toBeUndefined();
    expect((await harness.runtime.get(SessionStoreToken).get("plan-session"))?.plan?.steps)
      .toEqual(steps);
  } finally {
    await harness.dispose();
  }
});
