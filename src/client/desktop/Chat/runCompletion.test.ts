import { expect, test } from "bun:test";
import { runCompletionFromEvent } from "./runCompletion.js";

test("notifies only on a terminal Agent event", () => {
  expect(runCompletionFromEvent({ type: "tool_result" })).toBeUndefined();
  expect(runCompletionFromEvent({ type: "done" })).toEqual({
    status: "completed",
  });
  expect(runCompletionFromEvent({ type: "budget_exhausted" })).toEqual({
    status: "budget_exhausted",
  });
  expect(runCompletionFromEvent({ type: "error", error: { name: "AbortError" } })).toEqual({
    status: "aborted",
  });
  expect(runCompletionFromEvent({ type: "error", error: { message: "provider disconnected" } }))
    .toEqual({ status: "failed" });
});
