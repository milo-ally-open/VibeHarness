import { useCallback, useEffect, useState } from "react";
import { LuBot, LuPlus, LuTrash2 } from "react-icons/lu";
import { WorkflowEditor, type WorkflowProfileId } from "./workflowEditor.js";
import type { WorkflowDocument } from "@vibeharness/agent";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

type ProfileSummary = {
  readonly id: WorkflowProfileId;
  readonly name: string;
  readonly builtin: boolean;
};

const builtinProfileNames: Record<string, string> = {
  standard: "标准 Agent",
  minimal: "极简 Agent",
  complex: "复杂 Agent",
};

export function ArchitectureNavigation({
  sessionId,
  profile,
  onSelectProfile,
  selectedNodeId,
  onSelectNode,
}: {
  readonly sessionId?: string;
  readonly profile: WorkflowProfileId;
  readonly onSelectProfile: (profile: WorkflowProfileId) => void;
  readonly selectedNodeId?: string | null;
  readonly onSelectNode?: (nodeId: string | null) => void;
}) {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([
    { id: "standard", name: "标准", builtin: true },
    { id: "minimal", name: "极简", builtin: true },
    { id: "complex", name: "复杂", builtin: true },
  ]);
  const [roles, setRoles] = useState<WorkflowDocument["nodes"]>([]);
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  const refreshProfiles = useCallback(async () => {
    try {
      const result = await request<{ profiles: ProfileSummary[] }>("/api/workflow/profiles");
      setProfiles(result.profiles);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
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

  const selectProfile = async (nextProfile: WorkflowProfileId): Promise<boolean> => {
    try {
      if (sessionId) {
        await request("/api/workflow/selection", {
          method: "POST",
          body: JSON.stringify({ sessionId, profile: nextProfile }),
        });
      }
      onSelectProfile(nextProfile);
      onSelectNode?.(null);
      setError("");
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  };

  const createProfile = async () => {
    const name = window.prompt("新建 Agent 架构", "自定义 Agent")?.trim();
    if (!name) return;
    try {
      const result = await request<{ profile: WorkflowProfileId }>("/api/workflow/profiles", {
        method: "POST",
        body: JSON.stringify({ name, cloneFrom: profile }),
      });
      await refreshProfiles();
      await selectProfile(result.profile);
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
        await refreshProfiles();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }
    setEditingId(null);
  };

  const deleteProfile = async (item: ProfileSummary) => {
    if (item.builtin || !window.confirm(`删除自定义架构“${item.name}”？`)) return;
    try {
      if (sessionId && profile === item.id && !await selectProfile("standard")) return;
      await request(`/api/workflow/profiles?profile=${encodeURIComponent(item.id)}`, {
        method: "DELETE",
      });
      await refreshProfiles();
      if (profile === item.id) onSelectProfile("standard");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return <nav className="mc-panel mc-panel--conversations mc-arch__nav" aria-label="Agent 架构列表">
    <div className="mc-arch__head"><h1 className="mc-arch__heading">Agent 架构</h1></div>
    <div className="mc-arch__grouprow">
      <p className="mc-arch__grouplabel">主 Agent</p>
      <button className="mc-arch__groupadd" title="新建架构" aria-label="新建架构" onClick={() => void createProfile()}>
        <LuPlus size={12} />
      </button>
    </div>
    <ul className="mc-arch__roles">
      {profiles.map((item) => {
        const builtinName = builtinProfileNames[item.id];
        const label = item.builtin ? builtinName ?? item.name : item.name;
        const editing = editingId === item.id;
        return <li className="mc-arch__roleli" key={item.id}>
          <button
            className="mc-arch__roleitem"
            data-active={profile === item.id}
            aria-pressed={profile === item.id}
            onClick={() => void selectProfile(item.id)}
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
              <span className="mc-arch__roleid">{item.builtin ? item.id : "自定义架构"}</span>
            </span>
            <span className="mc-arch__rolebadges">
              {profile === item.id && <span className="mc-arch__badge">当前</span>}
            </span>
          </button>
          {!item.builtin && <button
            className="mc-arch__roledelete"
            title={`删除 ${label}`}
            aria-label={`删除 ${label}`}
            onClick={() => void deleteProfile(item)}
          ><LuTrash2 size={12} /></button>}
        </li>;
      })}
    </ul>
    <p className="mc-arch__grouplabel">子 Agent 角色</p>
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
            <span className="mc-arch__rolelabel">{role.data.name}</span>
            <span className="mc-arch__roleid">{role.data.role ?? role.id}</span>
          </span>
        </button>
      </li>)}
    </ul> : <p className="mc-arch__navempty">此架构尚未配置子 Agent 角色。</p>}
    {error && <p className="git-error">{error}</p>}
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
