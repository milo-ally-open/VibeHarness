import { expect, test } from "bun:test";
import { currentPlanStream } from "./planStream.js";

test("streams plan text across telemetry and reasoning events", () => {
  expect(currentPlanStream([
    { type: "text_delta", text: "# Plan\n" },
    { type: "usage_estimate" },
    { type: "reasoning_delta", text: "internal" },
    { type: "text_delta", text: "Steps" },
  ])).toBe("# Plan\nSteps");
});

test("discards intermediate text when a tool is called", () => {
  expect(currentPlanStream([
    { type: "text_delta", text: "Inspecting" },
    { type: "tool_start" },
    { type: "tool_result" },
    { type: "text_delta", text: "# Final" },
  ])).toBe("# Final");
});
