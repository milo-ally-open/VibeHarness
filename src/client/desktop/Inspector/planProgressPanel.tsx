import type { ReactNode } from "react";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LuCircle, LuCircleCheck, LuCircleX, LuListChecks, LuLoaderCircle } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import type { ToolLifecycleEvent } from "../Chat/toolEvents.js";
import "./planProgressPanel.css";

const MarkdownEditor = lazy(async () => ({ default: (await import("../Workspace/workspaceMarkdownEditor.js")).WorkspaceMarkdownEditor }));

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
  readonly mode?: "default" | "plan" | "goal" | "learn";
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
  streaming = false,
  editSignal = 0,
  onPlanChange,
  onImplement,
}: {
  readonly plan?: string;
  readonly planContent?: ReactNode;
  readonly renderPlanContent?: (plan: string) => ReactNode;
  readonly progress: PlanProgress | null;
  readonly busy?: boolean;
  readonly streaming?: boolean;
  readonly editSignal?: number;
  readonly onPlanChange?: (plan: string) => boolean;
  readonly onImplement?: (plan: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(plan ?? "");
  const [saveFailed, setSaveFailed] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const followStream = useRef(true);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (streaming && panel && followStream.current) panel.scrollTop = panel.scrollHeight;
    if (!streaming) followStream.current = true;
  }, [plan, streaming]);
  const saveDraft = () => {
    if (busy || !draft.trim()) return;
    const reviewed = draft.trim();
    if (!onPlanChange?.(reviewed)) {
      setSaveFailed(true);
      return;
    }
    setSaveFailed(false);
    setDraft(reviewed);
  };
  useEffect(() => {
    setDraft(plan ?? "");
    setSaveFailed(false);
  }, [plan]);
  useEffect(() => {
    if (editSignal > 0 && plan) setEditing(true);
  }, [editSignal]);
  useEffect(() => {
    if (streaming) setEditing(false);
  }, [streaming]);

  return <section className="plan-review" ref={panelRef} onScroll={(event) => {
    const panel = event.currentTarget;
    followStream.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 48;
  }}>
    <header className="plan-review__header">
      <div><LuListChecks size={18} aria-hidden="true" /><strong>{translate("plan.review")}</strong></div>
      <span>{translate(streaming ? "plan.generating" : plan ? "plan.ready" : "goal.unset")}</span>
    </header>
    {plan ? editing ? <div className="plan-review__editor">
        <Suspense fallback={<span>{translate("workspace.loadingMarkdown")}</span>}>
          <MarkdownEditor path="plan.md" workspacePath="" content={draft} resolveWorkspaceAssets={false}
            onChange={setDraft} onSave={saveDraft} />
        </Suspense>
        {saveFailed && <p role="alert">{translate("plan.saveFailed")}</p>}
      </div> : <div className="plan-review__content">{renderPlanContent ? renderPlanContent(plan) : planContent}</div>
      : <div className="plan-review__empty">
        <p>{translate(streaming ? "plan.generating" : "plan.emptyHint")}</p>
      </div>}
      {plan && !streaming && <div className="plan-review__actions">
        {editing ? <>
          <button type="button" className="plan-review__secondary" disabled={busy} onClick={() => {
            setDraft(plan);
            setSaveFailed(false);
            setEditing(false);
          }}>{translate("plan.cancel")}</button>
          <button type="button" disabled={busy || !draft.trim()} onClick={saveDraft}>{translate("plan.save")}</button>
        </> : <>
          <button type="button" className="plan-review__secondary" disabled={busy || !onPlanChange} onClick={() => setEditing(true)}>{translate("plan.edit")}</button>
          <button type="button" disabled={busy || !onImplement || !plan.trim()} onClick={() => onImplement?.(plan)}>{translate("plan.accept")}</button>
        </>}
      </div>}
    {progress && !editing && !streaming && <div className="plan-review__progress"><PlanProgressPanel progress={progress} /></div>}
  </section>;
}
