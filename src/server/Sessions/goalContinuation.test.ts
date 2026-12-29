import { describe, expect, it } from "bun:test";
import type { PersistentSessionGoal } from "@vibeharness/agent";
import { ProviderError } from "@vibeharness/model";
import { decideGoalContinuation, goalContinuationMessage, goalProviderRecoveryDelay, goalWorkFingerprint, MAX_STALLED_GOAL_SEGMENTS, shouldContinueGoalSegment } from "./goalContinuation.js";

const activeGoal: PersistentSessionGoal = {
  objective: "Finish the feature",
  status: "active",
  progress: "Inspecting implementation",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

describe("goal continuation", () => {
  it("does not count volatile output from the same command as new work", () => {
    const command = { command: "date" };
    expect(goalWorkFingerprint("exec", command, "10:00"))
      .toBe(goalWorkFingerprint("exec", command, "10:01"));
    expect(goalWorkFingerprint("exec", command, "10:00"))
      .not.toBe(goalWorkFingerprint("exec", { command: "git status" }, "10:00"));
    expect(goalWorkFingerprint("read", { path: "file.ts" }, "old"))
      .not.toBe(goalWorkFingerprint("read", { path: "file.ts" }, "new"));
  });
  it("recovers only retryable provider failures for active goals within the retry limit", () => {
    const error = new ProviderError("network", "Stream interrupted");
    expect(goalProviderRecoveryDelay(error, activeGoal, 0, false)).toBe(1_000);
    expect(goalProviderRecoveryDelay(error, activeGoal, 1, false)).toBe(2_000);
    expect(goalProviderRecoveryDelay(error, activeGoal, 2, false)).toBeUndefined();
    expect(goalProviderRecoveryDelay(error, activeGoal, 0, true)).toBeUndefined();
    expect(goalProviderRecoveryDelay(error, { ...activeGoal, status: "paused" }, 0, false)).toBeUndefined();
    expect(goalProviderRecoveryDelay(new ProviderError("auth", "Denied"), activeGoal, 0, false)).toBeUndefined();
    expect(goalProviderRecoveryDelay(new Error("network"), activeGoal, 0, false)).toBeUndefined();
  });
  it("retries an unchanged active goal and pauses only after repeated stalls", () => {
    for (let count = 0; count < MAX_STALLED_GOAL_SEGMENTS - 1; count++) {
      expect(decideGoalContinuation(activeGoal, activeGoal, false, count))
        .toEqual({ action: "continue", stalledSegments: count + 1 });
    }
    expect(decideGoalContinuation(activeGoal, activeGoal, false, MAX_STALLED_GOAL_SEGMENTS - 1).action).toBe("pause");
    expect(decideGoalContinuation(activeGoal, { ...activeGoal, evidence: ["Tests passed."] }, false, 2))
      .toEqual({ action: "continue", stalledSegments: 0 });
    expect(decideGoalContinuation(activeGoal, { ...activeGoal, progress: "Verified" }, false, 2))
      .toEqual({ action: "pause", stalledSegments: 3 });
    expect(decideGoalContinuation(activeGoal, activeGoal, false, 2, true))
      .toEqual({ action: "continue", stalledSegments: 0 });
    expect(decideGoalContinuation(activeGoal, { ...activeGoal, status: "complete" }, false, 0).action).toBe("stop");
    expect(decideGoalContinuation(activeGoal, activeGoal, true, 0).action).toBe("stop");
  });
  it("recognizes newly recorded evidence for an active goal", () => {
    expect(shouldContinueGoalSegment(activeGoal, {
      ...activeGoal,
      progress: "Implementation is complete; verification remains",
      evidence: ["Implementation tests passed."],
      updatedAt: "2026-12-01T00:01:00.000Z",
    }, false)).toBe(true);
  });

  it("does not count reordered evidence as new work", () => {
    const previous = { ...activeGoal, evidence: ["A", "B"] };
    expect(shouldContinueGoalSegment(previous, { ...previous, evidence: ["B", "A"] }, false)).toBe(false);
  });

  it("does not count evidence reused from an earlier segment as progress", () => {
    const previous = { ...activeGoal, evidence: ["B"] };
    const reused = { ...activeGoal, evidence: ["A"] };
    const seen = new Set(["A", "B"]);
    expect(shouldContinueGoalSegment(previous, reused, false, seen)).toBe(false);
    expect(decideGoalContinuation(previous, reused, false, 2, false, seen))
      .toEqual({ action: "pause", stalledSegments: 3 });
    expect(decideGoalContinuation(previous, { ...reused, evidence: ["C"] }, false, 2, false, seen))
      .toEqual({ action: "continue", stalledSegments: 0 });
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
    expect(goalContinuationMessage(activeGoal, 2)).toContain("Recovery attempt 2");
  });
});
