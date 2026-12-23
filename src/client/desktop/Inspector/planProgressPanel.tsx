import type { ReactNode } from "react";
import { useEffect, useState } from "react";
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

export function PlanProgressPanel({
  progress,
  mode = "default",
  onOpenPlanReply,
}: {
  readonly progress: PlanProgress | null;
  readonly mode?: "default" | "plan" | "goal";
  readonly onOpenPlanReply?: () => void;
}) {
  if (!progress || mode === "plan") {
    const emptyDescription = mode === "plan"
      ? "计划模式会把完整计划直接放在助手的最终回复中；这里不会重复显示一份。"
      : mode === "goal"
        ? "目标模式的执行清单会在 Agent 调用 update_plan 后显示在这里。"
        : "当前会话还没有执行清单。启用计划或目标模式后，相关内容会显示在聊天中或这里。";
    return <section className="plan-progress" aria-label="任务计划">
      <div className="plan-progress__empty">
        <LuListChecks size={22} aria-hidden="true" />
        <strong>{mode === "plan" ? "计划已在聊天回复中" : "当前会话还没有执行清单"}</strong>
        <span>{emptyDescription}</span>
        {mode === "plan" && onOpenPlanReply && <button
          type="button"
          className="plan-progress__open-reply"
          onClick={onOpenPlanReply}
        >定位最终回复</button>}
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

export function PlanReviewPanel({
  plan,
  planContent,
  renderPlanContent,
  progress,
  busy = false,
  onPlanChange,
  onImplement,
}: {
  readonly plan?: string;
  readonly planContent?: ReactNode;
  readonly renderPlanContent?: (plan: string) => ReactNode;
  readonly progress: PlanProgress | null;
  readonly busy?: boolean;
  readonly onPlanChange?: (plan: string) => void;
  readonly onImplement?: (plan: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(plan ?? "");
  useEffect(() => {
    setDraft(plan ?? "");
    setEditing(false);
  }, [plan]);

  return <section className="plan-review">
    <header className="plan-review__header">
      <div><LuListChecks size={17} aria-hidden="true" /><strong>计划审阅</strong></div>
      {plan && <div className="plan-review__actions">
        {editing ? <>
          <button type="button" className="plan-review__secondary" disabled={busy} onClick={() => {
            setDraft(plan);
            setEditing(false);
          }}>取消</button>
          <button type="button" disabled={busy || !draft.trim()} onClick={() => {
            const reviewed = draft.trim();
            setDraft(reviewed);
            setEditing(false);
            onPlanChange?.(reviewed);
          }}>保存计划</button>
        </> : <>
          <button type="button" className="plan-review__secondary" disabled={busy || !onPlanChange} onClick={() => setEditing(true)}>修改计划</button>
          <button type="button" disabled={busy || !onImplement || !plan.trim()} onClick={() => onImplement?.(plan)}>接受并实施</button>
        </>}
      </div>}
    </header>
    {plan ? editing ? <div className="plan-review__editor">
        <label htmlFor="plan-review-draft">编辑计划内容</label>
        <textarea id="plan-review-draft" value={draft} disabled={busy} onChange={(event) => setDraft(event.currentTarget.value)} />
        <span>保存后，实施会话将使用你审阅后的版本。</span>
      </div> : <div className="plan-review__content">{renderPlanContent ? renderPlanContent(plan) : planContent}</div>
      : <div className="plan-review__empty">
        <LuListChecks size={22} aria-hidden="true" />
        <strong>当前没有待审阅的计划</strong>
        <span>在聊天框输入 <code>/plan</code> 和任务描述后，计划会显示在这里。接受后将新建执行会话，原计划对话会保留。</span>
      </div>}
    {progress && <div className="plan-review__progress"><PlanProgressPanel progress={progress} /></div>}
  </section>;
}
