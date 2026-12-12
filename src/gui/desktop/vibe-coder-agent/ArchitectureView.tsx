import { useCallback, useEffect, useState } from "react";
import { LuBot, LuGitBranch, LuPlus, LuRefreshCw, LuSave, LuTrash2 } from "react-icons/lu";

type AgentRole = {
  id: string;
  name: string;
  instructions: string;
  maxTokens: number;
  maxToolCalls: number;
};

type Architecture = {
  maxDepth: number;
  maxChildrenPerRun: number;
  roles: AgentRole[];
};

const initialArchitecture: Architecture = {
  maxDepth: 2,
  maxChildrenPerRun: 5,
  roles: [],
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

export function ArchitectureNavigation() {
  return <section className="mc-panel mc-panel--conversations mc-architecture-nav">
    <h1>Agent 架构</h1>
    <p>查看委派流程，并配置子 Agent 的角色和执行边界。</p>
    <div className="mc-architecture-nav__item"><LuGitBranch size={15} />子 Agent 编排</div>
    <div className="mc-plugin-nav__note">
      配置按工作区保存。Agent 在每次委派时读取最新值，无需重启运行时。
    </div>
  </section>;
}

export function ArchitectureView() {
  const [architecture, setArchitecture] = useState<Architecture>(initialArchitecture);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await request<{ architecture: Architecture }>("/api/architecture");
      setArchitecture(result.architecture);
      setError("");
      setStatus("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const updateRole = (index: number, patch: Partial<AgentRole>) => {
    setArchitecture((current) => ({
      ...current,
      roles: current.roles.map((role, roleIndex) => roleIndex === index
        ? { ...role, ...patch }
        : role),
    }));
    setStatus("");
  };

  const addRole = () => {
    const id = `role-${Date.now().toString(36)}`;
    setArchitecture((current) => ({
      ...current,
      roles: [...current.roles, {
        id,
        name: "新角色",
        instructions: "说明该角色负责什么，以及它应如何完成和汇报任务。",
        maxTokens: 20_000,
        maxToolCalls: 16,
      }],
    }));
    setStatus("");
  };

  const save = async () => {
    setSaving(true);
    try {
      const result = await request<{ architecture: Architecture }>("/api/architecture", {
        method: "PUT",
        body: JSON.stringify(architecture),
      });
      setArchitecture(result.architecture);
      setError("");
      setStatus("已保存；后续委派将使用这套配置。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setStatus("");
    } finally {
      setSaving(false);
    }
  };

  return <section className="mc-architecture-view">
    <header className="mc-architecture-view__header">
      <div>
        <span className="inspector-eyebrow">AGENT RUNTIME</span>
        <h1>Agent 架构</h1>
        <p>配置主 Agent 如何委派任务，以及子 Agent 按什么角色执行。</p>
      </div>
      <div className="mc-architecture-view__actions">
        <button className="btn-quiet" onClick={() => void refresh()} disabled={loading || saving}>
          <LuRefreshCw size={14} className={loading ? "mc-plugin-view__spin" : undefined} />刷新
        </button>
        <button className="btn-primary" onClick={() => void save()} disabled={saving || loading}>
          <LuSave size={14} />{saving ? "保存中…" : "保存配置"}
        </button>
      </div>
    </header>

    {error && <p className="git-error">{error}</p>}
    {status && <p className="mc-architecture-view__status" role="status">{status}</p>}

    <div className="mc-architecture-flow" aria-label="Agent 委派流程">
      <article><span className="mc-architecture-flow__icon"><LuBot size={17} /></span><strong>主 Agent</strong><small>ReAct Loop</small></article>
      <span className="mc-architecture-flow__arrow">委派 task</span>
      <article><span className="mc-architecture-flow__icon"><LuGitBranch size={17} /></span><strong>子 Agent Runtime</strong><small>独立会话 · 共享工具面</small></article>
      <span className="mc-architecture-flow__arrow">报告回填</span>
      <article><span className="mc-architecture-flow__icon"><LuBot size={17} /></span><strong>主 Agent</strong><small>整合结果</small></article>
    </div>

    <div className="mc-architecture-grid">
      <section className="mc-architecture-card mc-architecture-card--limits">
        <div className="mc-architecture-card__heading">
          <div><h2>委派边界</h2><p>运行时会在创建子 Agent 前强制检查这些上限。</p></div>
        </div>
        <label>最大委派深度
          <input type="number" min={0} max={5} value={architecture.maxDepth}
            onChange={(event) => setArchitecture((current) => ({ ...current, maxDepth: Number(event.target.value) }))} />
          <small>0 表示禁止子 Agent 再次委派；上限为 5 层。</small>
        </label>
        <label>每个 Agent 最多创建的子任务
          <input type="number" min={0} max={20} value={architecture.maxChildrenPerRun}
            onChange={(event) => setArchitecture((current) => ({ ...current, maxChildrenPerRun: Number(event.target.value) }))} />
          <small>0 表示禁用委派；上限为 20 个子任务。</small>
        </label>
      </section>

      <section className="mc-architecture-card">
        <div className="mc-architecture-card__heading">
          <div><h2>子 Agent 角色</h2><p>角色指令和预算会实际传入每次委派运行。</p></div>
          <button className="btn-quiet" onClick={addRole} disabled={architecture.roles.length >= 20}>
            <LuPlus size={14} />添加角色
          </button>
        </div>
        {architecture.roles.map((role, index) => <article className="mc-role-card" key={`${role.id}-${index}`}>
          <div className="mc-role-card__heading">
            <span className="mc-role-card__icon"><LuBot size={15} /></span>
            <input aria-label="角色名称" value={role.name} maxLength={80}
              onChange={(event) => updateRole(index, { name: event.target.value })} />
            <input className="mc-role-card__id" aria-label="角色 id" value={role.id} maxLength={40}
              placeholder="role-id"
              onChange={(event) => updateRole(index, { id: event.target.value.toLocaleLowerCase().replace(/[^a-z0-9-]/g, "-") })} />
            <button className="icon-btn" title="删除角色" aria-label="删除角色" disabled={architecture.roles.length <= 1}
              onClick={() => setArchitecture((current) => ({
                ...current,
                roles: current.roles.filter((_, roleIndex) => roleIndex !== index),
              }))}>
              <LuTrash2 size={15} />
            </button>
          </div>
          <label>角色指令
            <textarea rows={3} value={role.instructions} maxLength={4_000}
              onChange={(event) => updateRole(index, { instructions: event.target.value })} />
          </label>
          <div className="mc-role-card__budgets">
            <label>最大 Token<input type="number" min={1_000} max={200_000} step={1_000}
              value={role.maxTokens} onChange={(event) => updateRole(index, { maxTokens: Number(event.target.value) })} /></label>
            <label>最大工具调用<input type="number" min={1} max={500}
              value={role.maxToolCalls} onChange={(event) => updateRole(index, { maxToolCalls: Number(event.target.value) })} /></label>
          </div>
        </article>)}
        {architecture.roles.length === 0 && <p className="muted-note">至少需要保留一个角色。</p>}
      </section>
    </div>
  </section>;
}
