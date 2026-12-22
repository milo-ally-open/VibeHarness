import { LuCircle, LuCircleCheck, LuCircleX, LuListChecks, LuLoaderCircle } from "react-icons/lu";
import type { ToolLifecycleEvent } from "../Chat/toolEvents.js";
import "./planProgressPanel.css";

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

const STATUS_LABEL: Record<PlanProgressStep["status"], string> = {
  pending: "待处理",
  in_progress: "进行中",
  completed: "已完成",
  cancelled: "已取消",
};

export function PlanProgressPanel({ progress }: { readonly progress: PlanProgress | null }) {
  if (!progress) {
    return <section className="plan-progress" aria-label="任务计划">
      <div className="plan-progress__empty">
        <LuListChecks size={22} aria-hidden="true" />
        <strong>当前会话还没有执行清单</strong>
        <span>Agent 更新任务步骤后，会在这里显示进度。</span>
      </div>
    </section>;
  }

  const completed = progress.steps.filter((step) => step.status === "completed").length;
  return <section className="plan-progress" aria-label="任务计划">
    <header className="plan-progress__summary">
      <div><LuListChecks size={17} aria-hidden="true" /><strong>执行清单</strong></div>
      <span>{completed}/{progress.steps.length} 项完成</span>
    </header>
    <ol className="plan-progress__steps">
      {progress.steps.map((step, index) => {
        const Icon = step.status === "completed"
          ? LuCircleCheck
          : step.status === "in_progress"
            ? LuLoaderCircle
            : step.status === "cancelled" ? LuCircleX : LuCircle;
        return <li data-status={step.status} key={`${index}:${step.title}`}>
          <Icon size={15} aria-hidden="true" />
          <span>{step.title}</span>
          <small>{STATUS_LABEL[step.status]}</small>
        </li>;
      })}
    </ol>
    {progress.explanation && <p className="plan-progress__note">{progress.explanation}</p>}
  </section>;
}
