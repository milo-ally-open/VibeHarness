import { useCallback, useEffect, useMemo, useState } from "react";
import { LuEye, LuEyeOff, LuRefreshCw, LuRotateCcw, LuSparkles, LuTrash2, LuUndo2 } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import { CustomSelect } from "../Settings/customSelect.js";

type LearnedSkill = {
  name: string;
  description: string;
  status: "tentative" | "active" | "retired";
  revision: number;
  scope: "user" | "project";
  body?: string;
};

type LearningSnapshot = {
  enabled: boolean;
  profile: Array<{ dimension: string; statement: string; status: string }>;
  guidelines: Array<{ id: string; text: string; status: string }>;
  skills: LearnedSkill[];
  ledger: Record<string, { helped: number; hurt: number }>;
  dailyCalls: { date: string; count: number };
};

type ConsolidateResponse = {
  applied: string[];
  rejected: Array<{ id?: string; reason: string }>;
  reason?: "empty" | "budget_exhausted" | "busy" | "no_session";
};

function shortWorkspaceName(workspacePath: string, names?: Readonly<Record<string, string>>): string {
  return names?.[workspacePath] ?? (workspacePath.split(/[\\/]/).filter(Boolean).pop() || workspacePath);
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  workspace?: string,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  if (workspace?.trim()) headers.set("x-vibeharness-workspace", workspace);
  const response = await fetch(path, {
    ...init,
    headers,
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body as T;
}

export function LearningView({
  sessionId,
  workspace,
  workspaces,
  workspaceNames,
}: {
  sessionId?: string;
  workspace?: string;
  workspaces?: readonly string[];
  workspaceNames?: Readonly<Record<string, string>>;
}) {
  const workspaceOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const candidate of [workspace, ...(workspaces ?? [])]) {
      const normalized = candidate?.trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      list.push(normalized);
    }
    return list;
  }, [workspace, workspaces]);

  const [selectedWorkspace, setSelectedWorkspace] = useState(
    () => workspace?.trim() || workspaceOptions[0] || "",
  );
  const targetWorkspace = selectedWorkspace && workspaceOptions.includes(selectedWorkspace)
    ? selectedWorkspace
    : (workspace?.trim() || workspaceOptions[0] || "");

  useEffect(() => {
    if (!targetWorkspace && workspaceOptions[0]) {
      setSelectedWorkspace(workspaceOptions[0]);
    }
  }, [targetWorkspace, workspaceOptions]);

  useEffect(() => {
    if (workspace?.trim()) {
      setSelectedWorkspace(workspace.trim());
    }
  }, [workspace]);

  const [snapshot, setSnapshot] = useState<LearningSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [distilling, setDistilling] = useState(false);
  const [focus, setFocus] = useState("");
  const [expandedSkill, setExpandedSkill] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setSnapshot(await request<LearningSnapshot>("/api/learning/items", {}, targetWorkspace));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [targetWorkspace]);

  useEffect(() => {
    setExpandedSkill(null);
    void refresh();
  }, [refresh]);

  async function run(action: () => Promise<unknown>, successNotice?: string) {
    setBusy(true);
    setError("");
    if (successNotice) setNotice("");
    try {
      await action();
      if (successNotice) setNotice(successNotice);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function consolidate() {
    if (!targetWorkspace) return;
    setBusy(true);
    setDistilling(true);
    setError("");
    setNotice("");
    const activeSessionForTarget = targetWorkspace === workspace ? sessionId : undefined;
    try {
      const result = await request<ConsolidateResponse>(
        "/api/learning/consolidate",
        {
          method: "POST",
          body: JSON.stringify({
            ...(activeSessionForTarget ? { sessionId: activeSessionForTarget } : {}),
            scope: "project",
            ...(focus.trim() ? { focus: focus.trim() } : {}),
          }),
        },
        targetWorkspace,
      );
      if (result.reason === "no_session" || result.reason === "empty") {
        setNotice(translate("learning.consolidatedNoSession"));
      } else if (result.reason === "budget_exhausted") {
        setNotice(translate("learning.consolidatedBudget"));
      } else if (result.reason === "busy") {
        setNotice(translate("learning.consolidatedBusy"));
      } else if (result.applied.length === 0 && result.rejected.length === 0) {
        setNotice(translate("learning.consolidatedEmpty"));
      } else {
        setNotice(translate("learning.consolidated", {
          applied: result.applied.length,
          rejected: result.rejected.length,
        }));
      }
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDistilling(false);
      setBusy(false);
    }
  }

  async function manageSkill(
    action: "delete" | "reactivate" | "rollback",
    skill: LearnedSkill,
  ) {
    await run(
      () => request(
        "/api/learning/skill",
        {
          method: "POST",
          body: JSON.stringify({ action, scope: skill.scope, name: skill.name }),
        },
        targetWorkspace,
      ),
      translate("learning.skillUpdated", { name: skill.name }),
    );
  }

  async function clearAll() {
    await run(
      () => request("/api/learning/items", { method: "DELETE" }, targetWorkspace),
      translate("learning.cleared"),
    );
    setConfirmClear(false);
    setExpandedSkill(null);
  }

  const skills = snapshot?.skills ?? [];
  const guidelines = snapshot?.guidelines.filter((item) => item.status !== "retired") ?? [];
  const profile = snapshot?.profile.filter((item) => item.status !== "retired") ?? [];
  const targetWorkspaceName = targetWorkspace
    ? shortWorkspaceName(targetWorkspace, workspaceNames)
    : translate("settings.noWorkspace");

  return <div className="mc-settings__inner mc-learning">
    <section className="mc-settings__section">
      <header>
        <h2>{translate("learning.title")}</h2>
        <p>{translate("learning.description")}</p>
      </header>
      <div className="mc-settings__card">
        <div className="mc-settings__row">
          <div>
            <strong>{translate("learning.targetWorkspace")}</strong>
            <span>{targetWorkspace || translate("learning.noWorkspaceHelp")}</span>
          </div>
          <CustomSelect
            ariaLabel={translate("learning.targetWorkspace")}
            value={targetWorkspace}
            disabled={busy || workspaceOptions.length === 0}
            placeholder={translate("settings.noWorkspace")}
            options={workspaceOptions.map((item) => ({
              value: item,
              label: `${shortWorkspaceName(item, workspaceNames)} · ${item}`,
            }))}
            onChange={(value) => {
              setSelectedWorkspace(value);
              setNotice("");
            }}
          />
        </div>
        <div className="mc-settings__row">
          <div>
            <label htmlFor="learning-distill-focus"><strong>{translate("learning.focusLabel")}</strong></label>
            <span>{translate("learning.focusHelp")}</span>
          </div>
          <input
            id="learning-distill-focus"
            type="text"
            className="mc-learning__focus"
            value={focus}
            disabled={busy}
            placeholder={translate("learning.focusPlaceholder")}
            onChange={(event) => setFocus(event.target.value)}
          />
        </div>
        <div className="mc-settings__row">
          <div><strong>{translate("learning.calls")}</strong><span>{translate("learning.budget")}</span></div>
          <span>{snapshot?.dailyCalls.count ?? "—"} · {snapshot?.dailyCalls.date || "—"}</span>
        </div>
        <div className="mc-settings__row">
          <div><strong>{translate("learning.clearTitle")}</strong><span>{translate("learning.clearHelp")}</span></div>
          {confirmClear ? <span className="mc-learning__confirm">
            <button type="button" className="btn-quiet" disabled={busy} onClick={() => setConfirmClear(false)}>{translate("learning.cancel")}</button>
            <button type="button" className="btn-danger" disabled={busy} onClick={() => void clearAll()}>{translate("learning.confirmClear")}</button>
          </span> : <button type="button" className="btn-quiet" disabled={busy || loading || !targetWorkspace} onClick={() => setConfirmClear(true)}>{translate("learning.clear")}</button>}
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
          <div className="mc-learning__toolbar-actions">
            <button
              type="button"
              className="btn-quiet"
              disabled={busy || loading || !targetWorkspace}
              onClick={() => void refresh()}
            ><LuRefreshCw size={13} />{translate("learning.refresh")}</button>
            <button
              type="button"
              className="mc-settings__button"
              disabled={busy || loading || !targetWorkspace}
              title={!targetWorkspace ? translate("learning.noWorkspaceHelp") : targetWorkspace}
              onClick={() => void consolidate()}
            ><LuSparkles size={14} />{distilling ? translate("learning.consolidateBusy") : translate("learning.consolidate")}</button>
          </div>
        </div>
        {skills.length === 0 && !loading
          ? <p className="mc-learning__empty">{translate("learning.emptySkills")}</p>
          : <ul className="mc-learning__list">{skills.map((skill) => {
            const key = `${skill.scope}:${skill.name}`;
            const stats = snapshot?.ledger[`${skill.scope}:skill:${skill.name}`];
            const isExpanded = expandedSkill === key;
            const scopeDisplay = skill.scope === "project" ? targetWorkspaceName : translate("learning.user");
            return <li className="mc-learning__item" key={key}>
              <div className="mc-learning__skill-main">
                <strong>{skill.name}</strong>
                <span>{skill.description}</span>
                <small>{scopeDisplay} · {translate("learning.revision", { revision: skill.revision })}</small>
              </div>
              <span className={`mc-learning__status mc-learning__status--${skill.status}`}>
                {skill.status === "active" ? translate("learning.active") : skill.status === "retired" ? translate("learning.retired") : translate("learning.tentative")}
              </span>
              <span className="mc-learning__stats" title={translate("learning.stats")}>+{stats?.helped ?? 0} / −{stats?.hurt ?? 0}</span>
              <div className="mc-learning__actions">
                {skill.body && <button
                  type="button"
                  className="btn-quiet"
                  aria-label={isExpanded ? translate("learning.hideContent") : translate("learning.previewContent")}
                  title={isExpanded ? translate("learning.hideContent") : translate("learning.previewContent")}
                  onClick={() => setExpandedSkill(isExpanded ? null : key)}
                >{isExpanded ? <LuEyeOff size={15} /> : <LuEye size={15} />}</button>}
                {skill.revision > 1 && <button type="button" className="btn-quiet" aria-label={translate("learning.rollback", { name: skill.name })} disabled={busy} onClick={() => void manageSkill("rollback", skill)}><LuUndo2 size={15} /></button>}
                {skill.status === "retired" && <button type="button" className="btn-quiet" aria-label={translate("learning.reactivate", { name: skill.name })} disabled={busy} onClick={() => void manageSkill("reactivate", skill)}><LuRotateCcw size={15} /></button>}
                <button type="button" className="btn-quiet" aria-label={translate("learning.delete", { name: skill.name })} disabled={busy} onClick={() => void manageSkill("delete", skill)}><LuTrash2 size={15} /></button>
              </div>
              {isExpanded && skill.body && <pre className="mc-learning__preview">{skill.body}</pre>}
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
