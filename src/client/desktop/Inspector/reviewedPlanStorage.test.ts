import { expect, test } from "bun:test";
import { readReviewedPlan, writeReviewedPlan } from "./reviewedPlanStorage.js";

test("saved plan is restored only for the matching session and source", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  const plan = { sessionId: "session", sourcePlan: "Original", content: "Reviewed" };
  expect(writeReviewedPlan(storage, plan)).toBe(true);
  expect(readReviewedPlan(storage, "session", "Original")).toEqual(plan);
  expect(readReviewedPlan(storage, "session", "New plan")).toBeNull();
  expect(readReviewedPlan(storage, "other", "Original")).toBeNull();
});

test("storage failures do not discard edits", () => {
  expect(writeReviewedPlan({ setItem: () => { throw new Error("Storage unavailable"); } },
    { sessionId: "s", sourcePlan: "old", content: "new" })).toBe(false);
});
