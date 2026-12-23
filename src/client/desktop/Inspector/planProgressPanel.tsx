import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { LuCircle, LuCircleCheck, LuCircleX, LuListChecks, LuLoaderCircle } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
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
  pending: "plan.pending",
  in_progress: "plan.inProgress",
  completed: "plan.completed",
  cancelled: "plan.cancelled",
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
    const emptyDescription = translate(mode === "plan" ? "plan.planOnly"
      : mode === "goal"
        ? "plan.goalEmpty"
        : "plan.empty");
    return <section className="plan-progress" aria-label={translate("plan.aria")}>
      <div className="plan-progress__empty">
        <LuListChecks size={22} aria-hidden="true" />
        <strong>{translate(mode === "plan" ? "plan.inChat" : "plan.noChecklist")}</strong>
        <span>{emptyDescription}</span>
        {mode === "plan" && onOpenPlanReply && <button
          type="button"
          className="plan-progress__open-reply"
          onClick={onOpenPlanReply}
        >{translate("plan.locate")}</button>}
      </div>
    </section>;
  }

  const completed = progress.steps.filter((step) => step.status === "completed").length;
  return <section className="plan-progress" aria-label={translate("plan.aria")}>
    <header className="plan-progress__summary">
      <div><LuListChecks size={17} aria-hidden="true" /><strong>{translate("plan.checklist")}</strong></div>
      <span>{translate("plan.doneCount", { done: completed, total: progress.steps.length })}</span>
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
          <small>{translate(STATUS_LABEL[step.status])}</small>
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
      <div><LuListChecks size={17} aria-hidden="true" /><strong>{translate("plan.review")}</strong></div>
      {plan && <div className="plan-review__actions">
        {editing ? <>
          <button type="button" className="plan-review__secondary" disabled={busy} onClick={() => {
            setDraft(plan);
            setEditing(false);
          }}>{translate("plan.cancel")}</button>
          <button type="button" disabled={busy || !draft.trim()} onClick={() => {
            const reviewed = draft.trim();
            setDraft(reviewed);
            setEditing(false);
            onPlanChange?.(reviewed);
          }}>{translate("plan.save")}</button>
        </> : <>
          <button type="button" className="plan-review__secondary" disabled={busy || !onPlanChange} onClick={() => setEditing(true)}>{translate("plan.edit")}</button>
          <button type="button" disabled={busy || !onImplement || !plan.trim()} onClick={() => onImplement?.(plan)}>{translate("plan.accept")}</button>
        </>}
      </div>}
    </header>
    {plan ? editing ? <div className="plan-review__editor">
        <label htmlFor="plan-review-draft">{translate("plan.editContent")}</label>
        <textarea id="plan-review-draft" value={draft} disabled={busy} onChange={(event) => setDraft(event.currentTarget.value)} />
        <span>{translate("plan.savedHint")}</span>
      </div> : <div className="plan-review__content">{renderPlanContent ? renderPlanContent(plan) : planContent}</div>
      : <div className="plan-review__empty">
        <LuListChecks size={22} aria-hidden="true" />
        <strong>{translate("plan.noReview")}</strong>
        <span>{translate("plan.emptyHint")}</span>
      </div>}
    {progress && <div className="plan-review__progress"><PlanProgressPanel progress={progress} /></div>}
  </section>;
}
