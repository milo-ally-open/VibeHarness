import { expect, test } from "bun:test";
import { latestPlanReplyMessageIndex } from "./planReplyTarget.js";

test("does not target an old assistant answer before the first plan-mode turn", () => {
  expect(latestPlanReplyMessageIndex([
    { role: "user", content: "Earlier task" },
    { role: "assistant", content: "Earlier answer" },
  ], [])).toBe(-1);
});

test("targets the final assistant message for the latest plan-mode turn only", () => {
  expect(latestPlanReplyMessageIndex([
    { role: "user", content: "Earlier task" },
    { role: "assistant", content: "Earlier answer" },
    { role: "user", content: "Make a plan" },
    { role: "assistant", content: "Plan details" },
    { role: "user", content: "Later task" },
    { role: "assistant", content: "Later answer" },
  ], [
    { mode: "default" },
    { mode: "plan" },
    { mode: "default" },
  ])).toBe(3);
});

test("does not target an old reply while a plan-mode turn has not answered", () => {
  expect(latestPlanReplyMessageIndex([
    { role: "user", content: "Earlier task" },
    { role: "assistant", content: "Earlier answer" },
    { role: "user", content: "Make a plan" },
  ], [
    { mode: "default" },
    { mode: "plan" },
  ])).toBe(-1);
});
