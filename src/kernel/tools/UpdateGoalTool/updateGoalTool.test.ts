import { expect, test } from "bun:test";
import { ToolCatalogToken } from "@vibeharness/sdk";
import { createAgentHarness } from "../../harness.js";
import {
  readPersistentSessionGoal,
  SessionDirectoryToken,
  writePersistentSessionGoal,
} from "../../context/Sessions/sessions.js";

test("update_goal persists evidence-backed lifecycle changes on the meta surface", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const catalog = harness.runtime.get(ToolCatalogToken);
    const directory = harness.runtime.get(SessionDirectoryToken);
    const sessionId = "goal-tool-session";
    await writePersistentSessionGoal(directory, sessionId, {
      objective: "Make the feature work and verify it.",
      status: "active",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(catalog.list("meta").map((tool) => tool.definition.name)).toContain("update_goal");
    expect(catalog.list("task").map((tool) => tool.definition.name)).not.toContain("update_goal");

    const emptyProgress = await catalog.execute("update_goal", { status: "active" }, {
      runId: "goal-run", sessionId,
    }, "meta");
    expect(emptyProgress.isError).toBe(true);

    const rejected = await catalog.execute("update_goal", { status: "complete" }, {
      runId: "goal-run",
      sessionId,
    }, "meta");
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("Concrete verification evidence is required");

    const completed = await catalog.execute("update_goal", {
      status: "complete",
      progress: "Implementation and validation finished.",
      evidence: ["bun test src/feature.test.ts passed."],
    }, { runId: "goal-run", sessionId }, "meta");
    expect(completed.isError).toBeUndefined();
    expect(await readPersistentSessionGoal(directory, sessionId)).toMatchObject({
      objective: "Make the feature work and verify it.",
      status: "complete",
      progress: "Implementation and validation finished.",
      evidence: ["bun test src/feature.test.ts passed."],
    });
    const reopened = await catalog.execute("update_goal", {
      status: "active", progress: "More work",
    }, { runId: "goal-run", sessionId }, "meta");
    expect(reopened.isError).toBe(true);
  } finally {
    await harness.dispose();
  }
});

test("update_goal requires a concrete stop reason when blocked", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const directory = harness.runtime.get(SessionDirectoryToken);
    const sessionId = "goal-blocked-session";
    await writePersistentSessionGoal(directory, sessionId, {
      objective: "Complete the task.",
      status: "active",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const result = await harness.runtime.get(ToolCatalogToken).execute("update_goal", {
      status: "blocked",
    }, { runId: "goal-run", sessionId }, "meta");
    expect(result.isError).toBe(true);
    expect(result.content).toContain("Explain what is blocking further progress");
  } finally {
    await harness.dispose();
  }
});

test("update_goal cannot resume or complete a user-paused goal", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const directory = harness.runtime.get(SessionDirectoryToken);
    const sessionId = "goal-paused-session";
    await writePersistentSessionGoal(directory, sessionId, {
      objective: "Verify the feature.",
      status: "paused",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const result = await harness.runtime.get(ToolCatalogToken).execute("update_goal", {
      status: "active",
    }, { runId: "goal-run", sessionId }, "meta");
    expect(result.isError).toBe(true);
    expect(await readPersistentSessionGoal(directory, sessionId)).toMatchObject({ status: "paused" });
  } finally {
    await harness.dispose();
  }
});
