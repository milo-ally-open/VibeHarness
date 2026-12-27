export type ReviewedPlan = {
  readonly sessionId: string;
  readonly sourcePlan: string;
  readonly content: string;
};

export function readReviewedPlan(storage: Pick<Storage, "getItem">, sessionId: string, sourcePlan: string): ReviewedPlan | null {
  try {
    const raw = storage.getItem(`vibeharness.reviewedPlan.${sessionId}`);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const plan = value as Partial<ReviewedPlan>;
    return plan.sessionId === sessionId && plan.sourcePlan === sourcePlan && typeof plan.content === "string"
      && plan.content.trim() ? plan as ReviewedPlan : null;
  } catch { return null; }
}

export function writeReviewedPlan(storage: Pick<Storage, "setItem">, plan: ReviewedPlan): boolean {
  try {
    storage.setItem(`vibeharness.reviewedPlan.${plan.sessionId}`, JSON.stringify(plan));
    return true;
  } catch { return false; }
}
