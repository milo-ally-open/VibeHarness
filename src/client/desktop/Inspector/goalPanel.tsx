import { useEffect, useState } from "react";
import { LuCircleCheck, LuPause, LuPlay, LuTarget, LuTrash2 } from "react-icons/lu";
import { Markdown } from "../Chat/markdown.js";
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
  const statusLabel = goal?.status === "active" ? "进行中"
    : goal?.status === "paused" ? "已暂停"
      : goal?.status === "blocked" ? "受阻"
        : goal?.status === "complete" ? "已完成" : "尚未设置";

  return <section className="goal-panel" aria-label="持久目标">
    <header className="goal-panel__header">
      <div><LuTarget size={18} aria-hidden="true" /><strong>会话目标</strong></div>
      <span data-status={goal?.status ?? "empty"}>{statusLabel}</span>
    </header>
    {editing ? <div className="goal-panel__editor">
      <label htmlFor="goal-objective">目标与完成条件</label>
      <textarea
        id="goal-objective"
        value={draft}
        maxLength={4_000}
        disabled={busy}
        onChange={(event) => setDraft(event.currentTarget.value)}
        placeholder="描述必须达成的结果、验收证据和重要约束…"
      />
      <div className="goal-panel__actions">
        <button type="button" disabled={busy} onClick={() => setEditing(false)}>取消</button>
        <button type="button" className="is-primary" disabled={busy || !draft.trim()} onClick={save}>保存目标</button>
      </div>
    </div> : goal ? <>
      <div className="goal-panel__objective"><Markdown content={goal.objective} /></div>
      {goal.progress && <section className="goal-panel__section">
        <h3>最近进展</h3><Markdown content={goal.progress} />
      </section>}
      {!!goal.evidence?.length && <section className="goal-panel__section">
        <h3><LuCircleCheck size={14} />核验依据</h3>
        <ul>{goal.evidence.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}</ul>
      </section>}
      {goal.stopReason && <p className="goal-panel__stop">{goal.stopReason}</p>}
      <div className="goal-panel__actions">
        <button type="button" disabled={busy} onClick={() => setEditing(true)}>编辑目标</button>
        {goal.status === "paused" || goal.status === "blocked" || goal.status === "complete"
          ? <button type="button" className="is-primary" disabled={busy} onClick={() => onAction("resume")}>
              <LuPlay size={14} />{goal.status === "complete" ? "重新开始" : "继续目标"}
            </button>
          : <button type="button" disabled={busy} onClick={() => onAction("pause")}><LuPause size={14} />暂停</button>}
        <button type="button" className="is-danger" disabled={busy} onClick={() => onAction("clear")}><LuTrash2 size={14} />清除</button>
      </div>
    </> : <div className="goal-panel__empty">
      <p>目标会保存在当前会话中，跨回合继续追踪进度，并在有核验依据后标记完成。</p>
      <button type="button" className="is-primary" disabled={busy} onClick={() => setEditing(true)}>设置目标</button>
    </div>}
    {error && <p className="goal-panel__error" role="alert">{error}</p>}
    {goal && <small className="goal-panel__updated">更新于 {new Date(goal.updatedAt).toLocaleString()}</small>}
  </section>;
}
