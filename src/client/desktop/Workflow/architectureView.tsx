import { useCallback, useEffect, useRef, useState } from "react";
import { LuBot, LuPlus, LuTrash2 } from "react-icons/lu";
import { WorkflowEditor, type WorkflowProfileId } from "./workflowEditor.js";
import type { WorkflowDocument } from "@vibeharness/agent";
import { translate, translateWorkflowNodeName } from "../I18n/i18n.js";
import { ConfirmDialog, type ConfirmDialogState } from "../Plugins/confirmDialog.js";
import { WorkflowProfileDialog } from "./workflowProfileDialog.js";
import { WORKFLOW_PROFILES_CHANGED_EVENT } from "./events.js";

export { WORKFLOW_PROFILES_CHANGED_EVENT } from "./events.js";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

export type WorkflowProfileSummary = {
  readonly id: WorkflowProfileId;
  readonly name: string;
  readonly builtin: boolean;
};

const builtinProfileNames: Record<string, string> = {
  standard: "architecture.standard",
  minimal: "architecture.minimal",
  complex: "architecture.complex",
};

export function ArchitectureNavigation({
  profile,
  onSelectProfile,
  onProfilesChange,
  selectedNodeId,
  onSelectNode,
}: {
  readonly sessionId?: string;
  readonly profile: WorkflowProfileId;
  readonly onSelectProfile: (profile: WorkflowProfileId) => void;
  readonly onProfilesChange?: (profiles: readonly WorkflowProfileSummary[]) => void;
  readonly selectedNodeId?: string | null;
  readonly onSelectNode?: (nodeId: string | null) => void;
}) {
  const [profiles, setProfiles] = useState<WorkflowProfileSummary[]>([
    { id: "standard", name: translate("architecture.standard"), builtin: true },
    { id: "minimal", name: translate("architecture.minimal"), builtin: true },
    { id: "complex", name: translate("architecture.complex"), builtin: true },
  ]);
  const [roles, setRoles] = useState<WorkflowDocument["nodes"]>([]);
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirmation, setConfirmation] = useState<ConfirmDialogState | null>(null);
  const onProfilesChangeRef = useRef(onProfilesChange);
  onProfilesChangeRef.current = onProfilesChange;

  const refreshProfiles = useCallback(async (notifyGlobal = false): Promise<WorkflowProfileSummary[] | undefined> => {
    try {
      const result = await request<{ profiles: WorkflowProfileSummary[] }>("/api/workflow/profiles");
      setProfiles(result.profiles);
      onProfilesChangeRef.current?.(result.profiles);
      if (notifyGlobal && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(WORKFLOW_PROFILES_CHANGED_EVENT, {
          detail: { profiles: result.profiles },
        }));
      }
      setError("");
      return result.profiles;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return undefined;
    }
  }, []);

  useEffect(() => { void refreshProfiles(); }, [refreshProfiles]);
  useEffect(() => {
    let current = true;
    void request<{ document: WorkflowDocument }>(`/api/workflow?profile=${encodeURIComponent(profile)}`)
      .then(({ document }) => {
        if (current) setRoles(document.nodes.filter((node) => node.type === "role"));
      })
      .catch((cause) => {
        if (current) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { current = false; };
  }, [profile]);

  const selectProfile = (nextProfile: WorkflowProfileId): void => {
    onSelectProfile(nextProfile);
    setError("");
  };

  const createProfile = async (name: string) => {
    setCreating(false);
    name = name.trim();
    if (!name) return;
    try {
      const result = await request<{ profile: WorkflowProfileId }>("/api/workflow/profiles", {
        method: "POST",
        body: JSON.stringify({ name, cloneFrom: profile }),
      });
      await refreshProfiles(true);
      selectProfile(result.profile);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const commitRename = async () => {
    if (!editingId) return;
    const name = draftName.trim();
    if (name) {
      try {
        await request("/api/workflow/profiles", {
          method: "PATCH",
          body: JSON.stringify({ profile: editingId, name }),
        });
        await refreshProfiles(true);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }
    setEditingId(null);
  };

  const deleteProfile = async (item: WorkflowProfileSummary) => {
    if (item.builtin) return;
    try {
      await request(`/api/workflow/profiles?profile=${encodeURIComponent(item.id)}`, {
        method: "DELETE",
      });
      await refreshProfiles(true);
      if (profile === item.id) onSelectProfile("standard");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return <nav className="mc-panel mc-panel--conversations mc-arch__nav" aria-label={translate("architecture.list")}>
    <div className="mc-arch__head"><h1 className="mc-arch__heading">{translate("architecture.title")}</h1></div>
    <div className="mc-arch__grouprow">
      <p className="mc-arch__grouplabel">{translate("architecture.primary")}</p>
      <button className="mc-arch__groupadd" title={translate("architecture.create")} aria-label={translate("architecture.create")} onClick={() => setCreating(true)}>
        <LuPlus size={12} />
      </button>
    </div>
    <ul className="mc-arch__roles">
      {profiles.map((item) => {
        const builtinName = builtinProfileNames[item.id];
        const label = item.builtin && builtinName ? translate(builtinName) : item.name;
        const editing = editingId === item.id;
        return <li className="mc-arch__roleli" key={item.id}>
          <button
            className="mc-arch__roleitem"
            data-active={profile === item.id}
            aria-pressed={profile === item.id}
            onClick={() => selectProfile(item.id)}
          >
            <span className="mc-arch__roleicon"><LuBot size={17} /></span>
            <span className="mc-arch__roletext">
              {editing ? <input
                className="mc-arch__renameinput"
                autoFocus
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                onBlur={() => void commitRename()}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void commitRename();
                  if (event.key === "Escape") setEditingId(null);
                }}
              /> : <span
                className="mc-arch__rolelabel"
                onDoubleClick={(event) => {
                  if (item.builtin) return;
                  event.stopPropagation();
                  setEditingId(item.id);
                  setDraftName(item.name);
                }}
              >{label}</span>}
              <span className="mc-arch__roleid">{item.builtin ? item.id : translate("architecture.custom")}</span>
            </span>
            <span className="mc-arch__rolebadges">
              {profile === item.id && <span className="mc-arch__badge">{translate("architecture.current")}</span>}
            </span>
          </button>
          {!item.builtin && <button
            className="mc-arch__roledelete"
            title={translate("architecture.delete", { name: label })}
            aria-label={translate("architecture.delete", { name: label })}
            onClick={() => setConfirmation({
              title: translate("architecture.delete", { name: label }),
              message: translate("architecture.deleteConfirm", { name: item.name }),
              danger: true,
              onConfirm: () => void deleteProfile(item),
            })}
          ><LuTrash2 size={12} /></button>}
        </li>;
      })}
    </ul>
    <p className="mc-arch__grouplabel">{translate("architecture.subagents")}</p>
    {roles.length > 0 ? <ul className="mc-arch__roles">
      {roles.map((role) => <li key={role.id}>
        <button
          className="mc-arch__roleitem"
          data-active={selectedNodeId === role.id}
          aria-pressed={selectedNodeId === role.id}
          onClick={() => onSelectNode?.(role.id)}
        >
          <span className="mc-arch__roleicon"><LuBot size={17} /></span>
          <span className="mc-arch__roletext">
            <span className="mc-arch__rolelabel">{translateWorkflowNodeName(role.data.name)}</span>
            <span className="mc-arch__roleid">{role.data.role ?? role.id}</span>
          </span>
        </button>
      </li>)}
    </ul> : <p className="mc-arch__navempty">{translate("architecture.empty")}</p>}
    {error && <p className="git-error">{error}</p>}
    {creating && <WorkflowProfileDialog onClose={() => setCreating(false)} onCreate={(name) => void createProfile(name)} />}
    <ConfirmDialog dialog={confirmation} onClose={() => setConfirmation(null)} />
  </nav>;
}

export function ArchitectureView({
  profile,
  selectedNodeId,
  onSelectNode,
}: {
  readonly profile: WorkflowProfileId;
  readonly selectedNodeId?: string | null;
  readonly onSelectNode?: (nodeId: string | null) => void;
}) {
  return <WorkflowEditor
    profile={profile}
    selectedNodeId={selectedNodeId}
    onSelectNode={onSelectNode}
  />;
}
