import { useCallback, useEffect, useState } from "react";
import { LuRotateCcw, LuSparkles, LuTrash2, LuUndo2 } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";

type LearnedSkill = {
  name: string;
  description: string;
  status: "tentative" | "active" | "retired";
  revision: number;
  scope: "user" | "project";
};

type LearningSnapshot = {
  enabled: boolean;
  profile: Array<{ dimension: string; statement: string; status: string }>;
  guidelines: Array<{ id: string; text: string; status: string }>;
  skills: LearnedSkill[];
  ledger: Record<string, { helped: number; hurt: number }>;
  dailyCalls: { date: string; count: number };
};

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body as T;
}

export function LearningView({ sessionId }: { sessionId?: string }) {
  const [snapshot, setSnapshot] = useState<LearningSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setSnapshot(await request<LearningSnapshot>("/api/learning/items"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(enabled: boolean) {
    await run(() => request("/api/learning", {
      method: "PUT",
      body: JSON.stringify({ enabled }),
    }));
  }

  async function consolidate() {
    if (!sessionId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ applied: string[]; rejected: Array<{ reason: string }> }>(
        "/api/learning/consolidate",
        { method: "POST", body: JSON.stringify({ sessionId }) },
      );
      setNotice(translate("learning.consolidated", { applied: result.applied.length, rejected: result.rejected.length }));
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function manageSkill(
    action: "delete" | "reactivate" | "rollback",
    skill: LearnedSkill,
  ) {
    await run(() => request("/api/learning/skill", {
      method: "POST",
      body: JSON.stringify({ action, scope: skill.scope, name: skill.name }),
    }));
  }

  async function clearAll() {
    await run(() => request("/api/learning/items", { method: "DELETE" }));
    setNotice(translate("learning.cleared"));
    setConfirmClear(false);
  }

  const skills = snapshot?.skills ?? [];
  const guidelines = snapshot?.guidelines.filter((item) => item.status !== "retired") ?? [];
  const profile = snapshot?.profile.filter((item) => item.status !== "retired") ?? [];

  return <div className="mc-settings__inner mc-learning">
    <section className="mc-settings__section">
      <header>
        <h2>{translate("learning.title")}</h2>
        <p>{translate("learning.description")}</p>
      </header>
      <div className="mc-settings__card">
        <div className="mc-settings__row">
          <div><strong>{translate("learning.auto")}</strong><span>{translate("learning.autoHelp")}</span></div>
          <label className="mc-learning__toggle">
            <input
              aria-label={translate("learning.auto")}
              type="checkbox"
              checked={snapshot?.enabled ?? false}
              disabled={loading || busy || !snapshot}
              onChange={(event) => void toggle(event.target.checked)}
            />
            <span>{snapshot?.enabled ? translate("learning.enabled") : translate("learning.disabled")}</span>
          </label>
        </div>
        <div className="mc-settings__row">
          <div><strong>{translate("learning.calls")}</strong><span>{translate("learning.budget")}</span></div>
          <span>{snapshot?.dailyCalls.count ?? "—"} · {snapshot?.dailyCalls.date || "—"}</span>
        </div>
        <div className="mc-settings__row">
          <div><strong>{translate("learning.clearTitle")}</strong><span>{translate("learning.clearHelp")}</span></div>
          {confirmClear ? <span className="mc-learning__confirm">
            <button className="btn-quiet" disabled={busy} onClick={() => setConfirmClear(false)}>{translate("learning.cancel")}</button>
            <button className="btn-danger" disabled={busy} onClick={() => void clearAll()}>{translate("learning.confirmClear")}</button>
          </span> : <button className="btn-quiet" disabled={busy} onClick={() => setConfirmClear(true)}>{translate("learning.clear")}</button>}
        </div>
      </div>
    </section>

    <section className="mc-settings__section">
      <header>
        <h2>{translate("learning.skills")}</h2>
        <p>{translate("learning.skillsHelp")}</p>
      </header>
      <div className="mc-settings__card">
        <div className="mc-settings__row mc-learning__toolbar">
          <strong>{loading ? translate("learning.loading") : translate("learning.skillCount", { count: skills.length })}</strong>
          <button
            className="mc-settings__button"
            disabled={busy || loading || !snapshot?.enabled || !sessionId}
            title={!sessionId ? translate("learning.openChat") : undefined}
            onClick={() => void consolidate()}
          ><LuSparkles size={14} />{translate("learning.consolidate")}</button>
        </div>
        {skills.length === 0 && !loading
          ? <p className="mc-learning__empty">{translate("learning.emptySkills")}</p>
          : <ul className="mc-learning__list">{skills.map((skill) => {
            const stats = snapshot?.ledger[`${skill.scope}:skill:${skill.name}`];
            return <li className="mc-learning__item" key={`${skill.scope}:${skill.name}`}>
              <div className="mc-learning__skill-main">
                <strong>{skill.name}</strong>
                <span>{skill.description}</span>
                <small>{skill.scope === "project" ? translate("learning.workspace") : translate("learning.user")} · {translate("learning.revision", { revision: skill.revision })}</small>
              </div>
              <span className={`mc-learning__status mc-learning__status--${skill.status}`}>
                {skill.status === "active" ? translate("learning.active") : skill.status === "retired" ? translate("learning.retired") : translate("learning.tentative")}
              </span>
              <span className="mc-learning__stats" title={translate("learning.stats")}>+{stats?.helped ?? 0} / −{stats?.hurt ?? 0}</span>
              <div className="mc-learning__actions">
                {skill.revision > 1 && <button className="btn-quiet" aria-label={translate("learning.rollback", { name: skill.name })} disabled={busy} onClick={() => void manageSkill("rollback", skill)}><LuUndo2 size={15} /></button>}
                {skill.status === "retired" && <button className="btn-quiet" aria-label={translate("learning.reactivate", { name: skill.name })} disabled={busy} onClick={() => void manageSkill("reactivate", skill)}><LuRotateCcw size={15} /></button>}
                <button className="btn-quiet" aria-label={translate("learning.delete", { name: skill.name })} disabled={busy} onClick={() => void manageSkill("delete", skill)}><LuTrash2 size={15} /></button>
              </div>
            </li>;
          })}</ul>}
      </div>
    </section>

    <section className="mc-settings__section">
      <header><h2>{translate("learning.notes")}</h2><p>{translate("learning.notesHelp")}</p></header>
      <div className="mc-settings__card">
        {profile.map((item, index) => <div className="mc-learning__note" key={`profile-${index}`}><small>{item.dimension}</small>{item.statement}</div>)}
        {guidelines.map((item) => <div className="mc-learning__note" key={item.id}><small>{translate("learning.rule", { id: item.id })}</small>{item.text}</div>)}
        {!loading && profile.length + guidelines.length === 0 && <p className="mc-learning__empty">{translate("learning.emptyNotes")}</p>}
      </div>
    </section>
    {notice && <p className="mc-learning__notice" role="status">{notice}</p>}
    {error && <p className="git-error" role="alert">{error}</p>}
  </div>;
}
