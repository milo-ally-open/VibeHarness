import { expect, test } from "bun:test";
import { reduceBackgroundJobsPanelVisibility, visibleBackgroundJobs } from "./backgroundJobsPanel.js";

test("background job panel collapses, expands, hides, restores, and resets", () => {
  expect(reduceBackgroundJobsPanelVisibility("open", "toggle-collapse")).toBe("collapsed");
  expect(reduceBackgroundJobsPanelVisibility("collapsed", "toggle-collapse")).toBe("open");
  expect(reduceBackgroundJobsPanelVisibility("open", "dismiss")).toBe("dismissed");
  expect(reduceBackgroundJobsPanelVisibility("dismissed", "restore")).toBe("open");
  expect(reduceBackgroundJobsPanelVisibility("dismissed", "reset")).toBe("open");
});

test("completed or cancelled background jobs disappear even when detached", () => {
  const visible = visibleBackgroundJobs([
    { id: "attached", command: "sleep 10", status: "running", isDetached: false },
    { id: "detached-running", command: "sleep 20", status: "running", isDetached: true },
    { id: "done", command: "sleep 1", status: "completed", isDetached: true },
    { id: "stopped", command: "sleep 1", status: "cancelled", isDetached: true },
    { id: "failed", command: "exit 1", status: "failed", isDetached: true },
  ]);
  expect(visible.map((job) => job.id)).toEqual(["attached", "detached-running"]);
});
