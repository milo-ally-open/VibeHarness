import { useCallback, useEffect, useState } from "react";
import { LuRotateCcw, LuSparkles, LuTrash2, LuUndo2 } from "react-icons/lu";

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
      setNotice(`已整合 ${result.applied.length} 项；拒绝 ${result.rejected.length} 项。`);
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
    setNotice("已清除用户级和工作区级学习内容。");
    setConfirmClear(false);
  }

  const skills = snapshot?.skills ?? [];
  const guidelines = snapshot?.guidelines.filter((item) => item.status !== "retired") ?? [];
  const profile = snapshot?.profile.filter((item) => item.status !== "retired") ?? [];

  return <div className="mc-settings__inner mc-learning">
    <section className="mc-settings__section">
      <header>
        <h2>持续学习</h2>
        <p>从完成的会话中整理可复用经验。学习结果保存在用户或工作区目录中，不会变成可执行代码。</p>
      </header>
      <div className="mc-settings__card">
        <div className="mc-settings__row">
          <div><strong>自动学习</strong><span>在有明确学习信号的回合后提取经验。</span></div>
          <label className="mc-learning__toggle">
            <input
              aria-label="自动学习"
              type="checkbox"
              checked={snapshot?.enabled ?? false}
              disabled={loading || busy || !snapshot}
              onChange={(event) => void toggle(event.target.checked)}
            />
            <span>{snapshot?.enabled ? "已开启" : "已关闭"}</span>
          </label>
        </div>
        <div className="mc-settings__row">
          <div><strong>今日模型调用</strong><span>自动学习和手动整合共用每日预算。</span></div>
          <span>{snapshot?.dailyCalls.count ?? "—"} 次 · {snapshot?.dailyCalls.date || "—"}</span>
        </div>
        <div className="mc-settings__row">
          <div><strong>清除已学习内容</strong><span>删除用户级和工作区级学习产物，不能撤销。</span></div>
          {confirmClear ? <span className="mc-learning__confirm">
            <button className="btn-quiet" disabled={busy} onClick={() => setConfirmClear(false)}>取消</button>
            <button className="btn-danger" disabled={busy} onClick={() => void clearAll()}>确认清除</button>
          </span> : <button className="btn-quiet" disabled={busy} onClick={() => setConfirmClear(true)}>清除</button>}
        </div>
      </div>
    </section>

    <section className="mc-settings__section">
      <header>
        <h2>技能</h2>
        <p>检查技能的有效状态和实际效果；可以恢复、回滚或删除学习技能。</p>
      </header>
      <div className="mc-settings__card">
        <div className="mc-settings__row mc-learning__toolbar">
          <strong>{loading ? "正在读取…" : `${skills.length} 个学习技能`}</strong>
          <button
            className="mc-settings__button"
            disabled={busy || loading || !snapshot?.enabled || !sessionId}
            title={!sessionId ? "先打开一个对话" : undefined}
            onClick={() => void consolidate()}
          ><LuSparkles size={14} />整合当前对话</button>
        </div>
        {skills.length === 0 && !loading
          ? <p className="mc-learning__empty">还没有学习技能。完成更多任务后，可以在这里手动整合当前对话。</p>
          : <ul className="mc-learning__list">{skills.map((skill) => {
            const stats = snapshot?.ledger[`${skill.scope}:skill:${skill.name}`];
            return <li className="mc-learning__item" key={`${skill.scope}:${skill.name}`}>
              <div className="mc-learning__skill-main">
                <strong>{skill.name}</strong>
                <span>{skill.description}</span>
                <small>{skill.scope === "project" ? "工作区" : "用户"} · 修订 {skill.revision}</small>
              </div>
              <span className={`mc-learning__status mc-learning__status--${skill.status}`}>
                {skill.status === "active" ? "有效" : skill.status === "retired" ? "已停用" : "试用中"}
              </span>
              <span className="mc-learning__stats" title="帮助 / 造成问题">+{stats?.helped ?? 0} / −{stats?.hurt ?? 0}</span>
              <div className="mc-learning__actions">
                {skill.revision > 1 && <button className="btn-quiet" aria-label={`回滚 ${skill.name}`} disabled={busy} onClick={() => void manageSkill("rollback", skill)}><LuUndo2 size={15} /></button>}
                {skill.status === "retired" && <button className="btn-quiet" aria-label={`恢复 ${skill.name}`} disabled={busy} onClick={() => void manageSkill("reactivate", skill)}><LuRotateCcw size={15} /></button>}
                <button className="btn-quiet" aria-label={`删除 ${skill.name}`} disabled={busy} onClick={() => void manageSkill("delete", skill)}><LuTrash2 size={15} /></button>
              </div>
            </li>;
          })}</ul>}
      </div>
    </section>

    <section className="mc-settings__section">
      <header><h2>已记录的偏好和规则</h2><p>只读查看当前 Agent 回忆时可能使用的内容。</p></header>
      <div className="mc-settings__card">
        {profile.map((item, index) => <div className="mc-learning__note" key={`profile-${index}`}><small>{item.dimension}</small>{item.statement}</div>)}
        {guidelines.map((item) => <div className="mc-learning__note" key={item.id}><small>规则 · {item.id}</small>{item.text}</div>)}
        {!loading && profile.length + guidelines.length === 0 && <p className="mc-learning__empty">尚未记录偏好或工作区规则。</p>}
      </div>
    </section>
    {notice && <p className="mc-learning__notice" role="status">{notice}</p>}
    {error && <p className="git-error" role="alert">{error}</p>}
  </div>;
}
