import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LuEye, LuEyeOff, LuFolderOpen, LuPencil, LuPower, LuRefreshCw, LuTrash2 } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import { CustomSelect } from "../Settings/customSelect.js";
import { requestConfirmation } from "../Dialogs/confirmation.js";

type LearnedSkill = {
  name: string;
  description: string;
  status: "tentative" | "active" | "retired";
  revision: number;
  scope: "project";
  path: string;
  editorPath: string;
  body?: string;
};

type LearningSnapshot = {
  enabled: boolean;
  profile: Array<{ dimension: string; statement: string; status: string }>;
  guidelines: Array<{ id: string; text: string; status: string }>;
  skills: LearnedSkill[];
  ledger: Record<string, { helped: number; hurt: number }>;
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
  workspace,
  workspaces,
  workspaceNames,
  onOpenSkillFile,
}: {
  workspace?: string;
  workspaces?: readonly string[];
  workspaceNames?: Readonly<Record<string, string>>;
  onOpenSkillFile?: (workspace: string, path: string) => void | Promise<void>;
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
  const [expandedSkill, setExpandedSkill] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busySkill, setBusySkill] = useState<string | null>(null);
  const skillActionPendingRef = useRef(false);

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

  const skills = snapshot?.skills ?? [];
  const guidelines = snapshot?.guidelines.filter((item) => item.status !== "retired") ?? [];
  const profile = snapshot?.profile.filter((item) => item.status !== "retired") ?? [];
  const targetWorkspaceName = targetWorkspace
    ? shortWorkspaceName(targetWorkspace, workspaceNames)
    : translate("settings.noWorkspace");

  async function manageSkill(action: "delete" | "retire" | "reactivate", skill: LearnedSkill) {
    if (!targetWorkspace || skillActionPendingRef.current) return;
    skillActionPendingRef.current = true;
    setBusySkill(skill.name);
    try {
      if (action === "delete" && !await requestConfirmation({
        title: translate("learning.deleteSkillTitle"),
        message: translate("learning.deleteSkillConfirm", { name: skill.name, workspace: targetWorkspaceName }),
        danger: true,
      })) return;

      setError("");
      setNotice("");
      const result = await request<{ ok: boolean }>("/api/learning/skill", {
        method: "POST",
        body: JSON.stringify({ action, scope: "project", name: skill.name }),
      }, targetWorkspace);
      if (!result.ok) throw new Error(translate("learning.skillActionFailed"));
      setNotice(translate(action === "delete" ? "learning.skillDeleted" : action === "retire" ? "learning.skillDisabled" : "learning.skillEnabled", { name: skill.name }));
      if (expandedSkill === `project:${skill.name}`) setExpandedSkill(null);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      skillActionPendingRef.current = false;
      setBusySkill(null);
    }
  }

  async function editSkillFile(skill: LearnedSkill) {
    if (!onOpenSkillFile) return;
    setError("");
    try {
      await onOpenSkillFile(targetWorkspace, skill.editorPath);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function revealSkillLocation(skill: LearnedSkill) {
    if (!targetWorkspace) return;
    const directory = skill.path.replace(/[\\/][^\\/]+$/, "");
    try {
      const result = await window.vibeHarness?.revealWorkspace(targetWorkspace, directory);
      if (result) setError(translate("learning.openLocationFailed", { error: result }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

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
            disabled={workspaceOptions.length === 0}
            placeholder={translate("settings.noWorkspace")}
            options={workspaceOptions.map((item) => ({
              value: item,
              label: `${shortWorkspaceName(item, workspaceNames)} · ${item}`,
            }))}
            onChange={(value) => {
              setSelectedWorkspace(value);
              setNotice("");
              setError("");
            }}
          />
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
              disabled={loading || !targetWorkspace}
              onClick={() => void refresh()}
            ><LuRefreshCw size={13} />{translate("learning.refresh")}</button>
          </div>
        </div>
        {skills.length === 0 && !loading
          ? <p className="mc-learning__empty">{translate("learning.emptySkills")}</p>
          : <ul className="mc-learning__list">{skills.map((skill) => {
            const key = `${skill.scope}:${skill.name}`;
            const stats = snapshot?.ledger[`${skill.scope}:skill:${skill.name}`];
            const isExpanded = expandedSkill === key;
            const disabled = busySkill !== null;
            return <li className="mc-learning__item" key={key}>
              <div className="mc-learning__skill-main">
                <strong>{skill.name}</strong>
                <span>{skill.description}</span>
                <small>{targetWorkspaceName} · {translate("learning.revision", { revision: skill.revision })}</small>
              </div>
              <div className="mc-learning__skill-meta">
                <span className={`mc-learning__status mc-learning__status--${skill.status}`}>
                  {skill.status === "active" ? translate("learning.active") : skill.status === "retired" ? translate("learning.retired") : translate("learning.tentative")}
                </span>
                <span className="mc-learning__stats" title={translate("learning.stats")}>+{stats?.helped ?? 0} / −{stats?.hurt ?? 0}</span>
              </div>
              <div className="mc-learning__actions">
                {skill.body && <button type="button" className="btn-quiet" disabled={disabled}
                  aria-label={isExpanded ? translate("learning.hideContent") : translate("learning.previewContent")}
                  title={isExpanded ? translate("learning.hideContent") : translate("learning.previewContent")}
                  onClick={() => setExpandedSkill(isExpanded ? null : key)}
                >{isExpanded ? <LuEyeOff size={14} /> : <LuEye size={14} />}{translate(isExpanded ? "learning.hideContent" : "learning.previewContent")}</button>}
                <button type="button" className="btn-quiet" disabled={disabled || !onOpenSkillFile}
                  onClick={() => void editSkillFile(skill)}
                ><LuPencil size={14} />{translate("learning.editSkill")}</button>
                <button type="button" className="btn-quiet" disabled={disabled}
                  onClick={() => void revealSkillLocation(skill)}
                ><LuFolderOpen size={14} />{translate("learning.openLocation")}</button>
                <button type="button" className="btn-quiet" data-enabled={skill.status === "retired"} disabled={disabled}
                  onClick={() => void manageSkill(skill.status === "retired" ? "reactivate" : "retire", skill)}
                ><LuPower size={14} />{translate(skill.status === "retired" ? "learning.enableSkill" : "learning.disableSkill")}</button>
                <button type="button" className="btn-quiet mc-learning__delete" disabled={disabled}
                  onClick={() => void manageSkill("delete", skill)}
                ><LuTrash2 size={14} />{translate("learning.deleteSkill")}</button>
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
