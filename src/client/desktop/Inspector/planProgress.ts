import type { ToolLifecycleEvent } from "../Chat/toolEvents.js";

export type PlanProgressStep = {
  readonly title: string;
  readonly status: "pending" | "in_progress" | "completed" | "cancelled";
};

export type PlanProgress = {
  readonly steps: readonly PlanProgressStep[];
  readonly explanation?: string;
};

const STEP_STATUSES = new Set<PlanProgressStep["status"]>([
  "pending",
  "in_progress",
  "completed",
  "cancelled",
]);

/** Read the latest structured execution checklist without copying the final assistant reply. */
export function latestPlanProgress(events: readonly ToolLifecycleEvent[]): PlanProgress | null {
  const event = [...events].reverse().find((item) =>
    item.type === "tool_result"
      && item.tool === "update_plan"
      && item.isError !== true,
  );
  if (!event || !event.input || typeof event.input !== "object" || Array.isArray(event.input)) {
    return null;
  }
  const input = event.input as Record<string, unknown>;
  if (!Array.isArray(input.steps)) return null;
  const steps = input.steps.flatMap((item): PlanProgressStep[] => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const value = item as Record<string, unknown>;
    if (typeof value.title !== "string" || !value.title.trim()
      || typeof value.status !== "string"
      || !STEP_STATUSES.has(value.status as PlanProgressStep["status"])) return [];
    return [{
      title: value.title.trim(),
      status: value.status as PlanProgressStep["status"],
    }];
  });
  if (!steps.length) return null;
  return {
    steps,
    ...(typeof input.explanation === "string" && input.explanation.trim()
      ? { explanation: input.explanation.trim() }
      : {}),
  };
}
