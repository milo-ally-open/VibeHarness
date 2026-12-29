import { expect, test } from "bun:test";
import { isQueuedPromptRecorded } from "./queuedPromptDelivery.js";

test("only a newly recorded matching prompt acknowledges recovery", () => {
  const previous = [{ role: "user", content: "Continue" }] as const;
  expect(isQueuedPromptRecorded(previous, 1, "user", "Continue")).toBe(false);
  expect(isQueuedPromptRecorded([...previous, { role: "assistant", content: "Continue" }], 1, "user", "Continue")).toBe(false);
  expect(isQueuedPromptRecorded([...previous, { role: "user", content: "Continue" }], 1, "user", "Continue")).toBe(true);
  expect(isQueuedPromptRecorded([{ role: "developer", content: "Handoff" }], 0, "developer", "Handoff")).toBe(true);
});
