import { describe, expect, it } from "bun:test";
import type { PersistentSessionGoal } from "@vibeharness/agent";
import { goalContinuationMessage, shouldContinueGoalSegment } from "./goalContinuation.js";

const activeGoal: PersistentSessionGoal = {
  objective: "Finish the feature",
  status: "active",
  progress: "Inspecting implementation",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

describe("goal continuation", () => {
  it("continues when an active goal records new progress", () => {
    expect(shouldContinueGoalSegment(activeGoal, {
      ...activeGoal,
      progress: "Implementation is complete; verification remains",
      updatedAt: "2026-12-01T00:01:00.000Z",
    }, false)).toBe(true);
  });

  it("stops when progress did not change even if the timestamp changed", () => {
    expect(shouldContinueGoalSegment(activeGoal, {
      ...activeGoal,
      updatedAt: "2026-12-01T00:01:00.000Z",
    }, false)).toBe(false);
  });

  it("stops for complete, blocked, paused, missing, and queued goals", () => {
    expect(shouldContinueGoalSegment(activeGoal, { ...activeGoal, status: "complete" }, false)).toBe(false);
    expect(shouldContinueGoalSegment(activeGoal, { ...activeGoal, status: "blocked" }, false)).toBe(false);
    expect(shouldContinueGoalSegment(activeGoal, { ...activeGoal, status: "paused" }, false)).toBe(false);
    expect(shouldContinueGoalSegment(activeGoal, undefined, false)).toBe(false);
    expect(shouldContinueGoalSegment(activeGoal, { ...activeGoal, progress: "More work done" }, true)).toBe(false);
  });

  it("keeps internal continuation clearly distinct from a user request", () => {
    const prompt = goalContinuationMessage(activeGoal);
    expect(prompt).toContain("internal workflow continuation, not a new user request");
    expect(prompt).toContain(activeGoal.objective);
    expect(prompt).toContain(activeGoal.progress!);
  });
});
