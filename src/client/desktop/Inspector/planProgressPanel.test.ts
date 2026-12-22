import { expect, test } from "bun:test";
import { latestPlanProgress } from "./planProgressPanel.js";

test("uses the latest successful update_plan checklist and ignores failed updates", () => {
  const progress = latestPlanProgress([
    {
      type: "tool_result",
      tool: "update_plan",
      input: { steps: [{ title: "Old", status: "completed" }] },
    },
    {
      type: "tool_result",
      tool: "update_plan",
      isError: true,
      input: { steps: [{ title: "Failed", status: "in_progress" }] },
    },
    {
      type: "tool_result",
      tool: "update_plan",
      input: {
        steps: [
          { title: " Inspect files ", status: "completed" },
          { title: "Implement", status: "in_progress" },
          { title: "Ignore malformed row", status: "unknown" },
          { title: "   ", status: "pending" },
        ],
        explanation: "  Verify the changed files.  ",
      },
    },
  ]);

  expect(progress).toEqual({
    steps: [
      { title: "Inspect files", status: "completed" },
      { title: "Implement", status: "in_progress" },
    ],
    explanation: "Verify the changed files.",
  });
});

test("returns no checklist when the session has no valid plan update", () => {
  expect(latestPlanProgress([
    { type: "tool_result", tool: "read_file", input: { steps: [{ title: "Read", status: "completed" }] } },
    { type: "tool_result", tool: "update_plan", isError: true, input: { steps: [{ title: "Failed", status: "pending" }] } },
    { type: "tool_result", tool: "update_plan", input: { steps: [null, { title: "Bad status", status: "unknown" }] } },
  ])).toBeNull();
});
