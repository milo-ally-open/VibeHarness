import { useEffect, useState } from "react";
import { LuCircleCheck, LuPause, LuPlay, LuTarget, LuTrash2 } from "react-icons/lu";
import { Markdown } from "../Chat/markdown.js";
import { formatDate, translate } from "../I18n/i18n.js";
import "./goalPanel.css";

export type SessionGoal = {
  readonly objective: string;
  readonly status: "active" | "paused" | "blocked" | "complete";
  readonly progress?: string;
  readonly evidence?: readonly string[];
  readonly stopReason?: string;
  readonly updatedAt: string;
};

export type GoalAction = "set" | "edit" | "pause" | "resume" | "clear";

export function GoalPanel({
  goal,
  busy = false,
  error,
  editSignal = 0,
  onAction,
}: {
  readonly goal?: SessionGoal;
  readonly busy?: boolean;
  readonly error?: string;
  readonly editSignal?: number;
  readonly onAction: (action: GoalAction, objective?: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal?.objective ?? "");
  useEffect(() => {
    if (!editing) setDraft(goal?.objective ?? "");
  }, [editing, goal?.objective]);
  useEffect(() => {
    if (editSignal > 0) setEditing(true);
  }, [editSignal]);

  const save = () => {
    const objective = draft.trim();
    if (!objective) return;
    onAction(goal ? "edit" : "set", objective);
    setEditing(false);
  };
  const statusLabel = translate(goal?.status === "active" ? "goal.active"
    : goal?.status === "paused" ? "goal.paused"
      : goal?.status === "blocked" ? "goal.blocked"
        : goal?.status === "complete" ? "goal.complete" : "goal.unset");

  return <section className="goal-panel" aria-label={translate("goal.aria")}>
    <header className="goal-panel__header">
      <div><LuTarget size={18} aria-hidden="true" /><strong>{translate("goal.title")}</strong></div>
      <span data-status={goal?.status ?? "empty"}>{statusLabel}</span>
    </header>
    {editing ? <div className="goal-panel__editor">
      <label htmlFor="goal-objective">{translate("goal.label")}</label>
      <textarea
        id="goal-objective"
        value={draft}
        maxLength={4_000}
        disabled={busy}
        onChange={(event) => setDraft(event.currentTarget.value)}
        placeholder={translate("goal.placeholder")}
      />
      <div className="goal-panel__actions">
        <button type="button" disabled={busy} onClick={() => setEditing(false)}>{translate("goal.cancel")}</button>
        <button type="button" className="is-primary" disabled={busy || !draft.trim()} onClick={save}>{translate("goal.save")}</button>
      </div>
    </div> : goal ? <>
      <div className="goal-panel__objective"><Markdown content={goal.objective} /></div>
      {goal.progress && <section className="goal-panel__section">
        <h3>{translate("goal.progress")}</h3><Markdown content={goal.progress} />
      </section>}
      {!!goal.evidence?.length && <section className="goal-panel__section">
        <h3><LuCircleCheck size={14} />{translate("goal.evidence")}</h3>
        <ul>{goal.evidence.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}</ul>
      </section>}
      {goal.stopReason && <p className="goal-panel__stop">{goal.stopReason}</p>}
      <div className="goal-panel__actions">
        <button type="button" disabled={busy} onClick={() => setEditing(true)}>{translate("goal.edit")}</button>
        {goal.status === "paused" || goal.status === "blocked" || goal.status === "complete"
          ? <button type="button" className="is-primary" disabled={busy} onClick={() => onAction("resume")}>
              <LuPlay size={14} />{translate(goal.status === "complete" ? "goal.restart" : "goal.resume")}
            </button>
          : <button type="button" disabled={busy} onClick={() => onAction("pause")}><LuPause size={14} />{translate("goal.pause")}</button>}
        <button type="button" className="is-danger" disabled={busy} onClick={() => onAction("clear")}><LuTrash2 size={14} />{translate("goal.clear")}</button>
      </div>
    </> : <div className="goal-panel__empty">
      <p>{translate("goal.help")}</p>
      <button type="button" className="is-primary" disabled={busy} onClick={() => setEditing(true)}>{translate("goal.set")}</button>
    </div>}
    {error && <p className="goal-panel__error" role="alert">{error}</p>}
    {goal && <small className="goal-panel__updated">{translate("goal.updated", { date: formatDate(new Date(goal.updatedAt), { dateStyle: "short", timeStyle: "short" }) })}</small>}
  </section>;
}
