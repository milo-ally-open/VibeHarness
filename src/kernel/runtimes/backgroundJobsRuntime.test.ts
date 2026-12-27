import { expect, test } from "bun:test";
import { ToolCatalogToken } from "@vibeharness/sdk";
import { createAgentHarness } from "../harness.js";
import { BackgroundJobsToken } from "./backgroundJobs.js";

test("separately bundled exec and background_jobs share the runtime-owned job registry", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const context = { sessionId: "bundled-background-session", runId: "bundled-background-run" };
    const jobs = harness.runtime.get(BackgroundJobsToken);
    const id = jobs.start(context.sessionId, "simulated long-running command", (signal) => new Promise((resolve) => {
      if (signal.aborted) resolve({ content: "cancelled" });
      else signal.addEventListener("abort", () => resolve({ content: "cancelled" }), { once: true });
    }));
    jobs.detach(context.sessionId, id);

    const catalog = harness.runtime.get(ToolCatalogToken);
    const listed = await catalog.execute("background_jobs", { action: "list" }, context);
    expect(listed.isError).not.toBe(true);
    expect(JSON.parse(listed.content)).toEqual([
      expect.objectContaining({ id, command: "simulated long-running command", status: "running", isDetached: true }),
    ]);

    const status = await catalog.execute("background_jobs", { action: "status", id }, context);
    expect(JSON.parse(status.content)).toMatchObject({ id, status: "running" });

    await catalog.execute("background_jobs", { action: "cancel", id }, context);
    const finished = await catalog.execute("background_jobs", { action: "wait", id, timeout_ms: 1_000 }, context);
    expect(JSON.parse(finished.content)).toMatchObject({ id, status: "cancelled" });
  } finally {
    await harness.dispose();
  }
}, 30_000);
