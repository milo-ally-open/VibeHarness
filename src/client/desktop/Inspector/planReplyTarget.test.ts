import { expect, test } from "bun:test";
import { buildPlanHandoffPrompt, latestPlanReplyMessageIndex } from "./planReplyTarget.js";

test("plan handoff retains the original request and the entire reviewed plan", () => {
  const plan = `# Plan\n\n${"- Verify a distinct acceptance criterion.\n".repeat(80)}`;
  const prompt = buildPlanHandoffPrompt("  Keep user constraints.  ", plan);

  expect(prompt).toContain("Original request:\nKeep user constraints.");
  expect(prompt).toContain(`Approved plan:\n${plan.trim()}`);
  expect(prompt).toContain("Preserve the original request and constraints");
});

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

test("keeps an in-run steer message inside the plan turn when locating its final reply", () => {
  expect(latestPlanReplyMessageIndex([
    { role: "user", content: "Earlier task", createdAt: "2026-12-15T10:00:00.100Z" },
    { role: "assistant", content: "Earlier answer", createdAt: "2026-12-15T10:00:01.000Z" },
    { role: "user", content: "Make a plan", createdAt: "2026-12-15T10:00:02.100Z" },
    { role: "user", content: "Please include rollback steps", createdAt: "2026-12-15T10:00:03.000Z" },
    { role: "assistant", content: "Plan details with rollback steps", createdAt: "2026-12-15T10:00:04.000Z" },
    { role: "user", content: "Later task", createdAt: "2026-12-15T10:00:05.100Z" },
    { role: "assistant", content: "Later answer", createdAt: "2026-12-15T10:00:06.000Z" },
  ], [
    { mode: "default", startedAt: "2026-12-15T10:00:00.000Z" },
    { mode: "plan", startedAt: "2026-12-15T10:00:02.000Z" },
    { mode: "default", startedAt: "2026-12-15T10:00:05.000Z" },
  ])).toBe(4);
});

test("does not use a later run's answer when a plan turn ended without a reply", () => {
  expect(latestPlanReplyMessageIndex([
    { role: "user", content: "Make a plan", createdAt: "2026-12-15T10:00:00.100Z" },
    { role: "user", content: "Later task", createdAt: "2026-12-15T10:00:02.100Z" },
    { role: "assistant", content: "Later answer", createdAt: "2026-12-15T10:00:03.000Z" },
  ], [
    { mode: "plan", startedAt: "2026-12-15T10:00:00.000Z" },
    { mode: "default", startedAt: "2026-12-15T10:00:02.000Z" },
  ])).toBe(-1);
});

test("selects the final plan after intermediate tool calls and commentary", () => {
  expect(latestPlanReplyMessageIndex([
    { role: "user", content: "Plan the change" },
    { role: "assistant", content: "Inspecting", toolCalls: [{}] },
    { role: "tool", content: "Found files" },
    { role: "assistant", content: "# Proposed plan" },
    { role: "user", content: "Implement" },
    { role: "assistant", content: "Done" },
  ], [{ mode: "plan" }, { mode: "default" }])).toBe(3);
});

test("finds a plan when the user message was saved before the run started", () => {
  expect(latestPlanReplyMessageIndex([
    { role: "user", content: "Plan", createdAt: "2026-12-15T10:00:00.000Z" },
    { role: "assistant", content: "Proposed plan", createdAt: "2026-12-15T10:00:02.000Z" },
  ], [{ mode: "plan", startedAt: "2026-12-15T10:00:01.000Z" }])).toBe(1);
});
