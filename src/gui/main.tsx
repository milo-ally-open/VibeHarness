import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  LuAlarmClock,
  LuArrowDown,
  LuArrowUp,
  LuBlocks,
  LuCheck,
  LuChevronDown,
  LuCircleHelp,
  LuFileText,
  LuGitBranch,
  LuHouse,
  LuMinus,
  LuPanelRight,
  LuPlus,
  LuSearch,
  LuSettings,
  LuShieldAlert,
  LuSquarePen,
  LuSquare,
  LuWorkflow,
  LuX,
} from "react-icons/lu";
import "./styles.css";

type Session = {
  id: string;
  createdAt: string;
  updatedAt: string;
  messages: Array<{ role: string; content: string; name?: string }>;
};
type Model = { id: string; provider: string; displayName: string };
type Approval = { approvalId: string; tool: string; arguments: unknown };
type AgentEvent = Record<string, unknown> & { type?: string };

const api = async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value as T;
};

function App() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [model, setModel] = useState(localStorage.getItem("vibeharness.model") ?? "");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("正在连接 Agent…");
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [inspector, setInspector] = useState(true);
  const [view, setView] = useState("chat");
  const [openAI, setOpenAI] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const streamRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void refreshSessions();
    void loadModels();
    void api<{ profile: unknown }>("/api/openai/profile").then(({ profile }) => setOpenAI(Boolean(profile))).catch(() => {});
    void window.vibeHarness?.getWindowState().then((state) => setMaximized(state.maximized));
    return window.vibeHarness?.onWindowStateChange(setMaximized);
  }, []);

  useEffect(() => {
    streamRef.current?.scrollTo({ top: streamRef.current.scrollHeight, behavior: "smooth" });
  }, [session?.messages.length, events]);

  async function refreshSessions(selectId?: string) {
    try {
      const result = await api<{ sessions: Session[] }>("/api/sessions");
      setSessions(result.sessions);
      const wanted = selectId ?? session?.id ?? localStorage.getItem("vibeharness.session");
      const selected = result.sessions.find((item) => item.id === wanted) ?? result.sessions[0];
      if (selected) await selectSession(selected.id);
      else await createSession();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function selectSession(id: string) {
    const result = await api<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`);
    setSession(result.session);
    localStorage.setItem("vibeharness.session", id);
    setEvents([]);
  }

  async function createSession() {
    const result = await api<{ session: Session }>("/api/sessions", { method: "POST", body: "{}" });
    setSession(result.session);
    localStorage.setItem("vibeharness.session", result.session.id);
    setSessions((items) => [result.session, ...items.filter((item) => item.id !== result.session.id)]);
    setEvents([]);
    setStatus("新会话已就绪");
    textareaRef.current?.focus();
  }

  async function loadModels() {
    try {
      const result = await api<{ models: Model[] }>("/api/models");
      setModels(result.models);
      if (!model && result.models[0]) setModel(result.models[0].id);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function send() {
    const text = draft.trim();
    if (!session || !text || busy) return;
    setDraft("");
    setBusy(true);
    setStatus("Agent 正在思考…");
    setEvents([]);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: text, model: model || undefined }),
      });
      if (!response.ok || !response.body) throw new Error((await response.text()) || `HTTP ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) processFrame(frame);
        if (done) break;
      }
      await refreshSessions(session.id);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
      textareaRef.current?.focus();
    }
  }

  function processFrame(frame: string) {
    const separator = frame.indexOf("\n\n");
    if (separator < 0) return;
    const header = frame.slice(0, separator);
    const line = frame.slice(separator + 2).split(/\r?\n/).find((entry) => entry.startsWith("data:"));
    if (!line) return;
    const data = JSON.parse(line.slice(5).trim()) as AgentEvent;
    if (header.includes("event: approval")) {
      setApprovals((items) => [...items, data as unknown as Approval]);
      setStatus(`等待批准：${String(data.tool)}`);
      return;
    }
    if (header.includes("event: server_error")) {
      setStatus(String(data.error ?? "服务端错误"));
      return;
    }
    setEvents((items) => [...items, data]);
    if (data.type === "tool_start") setStatus(`正在运行 ${String(data.tool)}…`);
    if (data.type === "done") setStatus("就绪");
    if (data.type === "budget_exhausted") setStatus(`已达到预算上限：${String(data.reason)}`);
    if (data.type === "error") setStatus(String((data.error as { message?: string })?.message ?? "Agent 错误"));
  }

  async function decide(item: Approval, approved: boolean) {
    await api(`/api/approvals/${encodeURIComponent(item.approvalId)}`, {
      method: "POST",
      body: JSON.stringify({ approved }),
    });
    setApprovals((items) => items.filter((candidate) => candidate.approvalId !== item.approvalId));
    setStatus(approved ? `已批准 ${item.tool}` : `已拒绝 ${item.tool}`);
  }

  async function login() {
    setStatus("正在打开 OpenAI 登录…");
    try {
      await api("/api/openai/sign-in", { method: "POST", body: "{}" });
      setOpenAI(true);
      await loadModels();
      setStatus("OpenAI 已连接");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  const empty = !session?.messages.length;
  const navItems = [
    ["chat", LuHouse, "对话"], ["architecture", LuWorkflow, "Agent 架构"],
    ["git", LuGitBranch, "Git"], ["plugins", LuBlocks, "插件"],
    ["automation", LuAlarmClock, "自动化"], ["settings", LuSettings, "设置"],
  ] as const;

  return <div className="mc-root">
    <header className={`mc-titlebar${window.vibeHarness ? " is-electron" : ""}`}>
      <div className="mc-titlebar__brand"><span className="wordmark">VibeHarness</span></div>
      <div className="titlebar-status"><span className="status-dot" /> Agent Runtime</div>
      <div className="mc-titlebar__plugins">
        <button className="mc-pill" onClick={login}>{openAI ? "OpenAI 已连接" : "连接 OpenAI"}</button>
      </div>
      {window.vibeHarness && <div className="window-controls">
        <button className="window-control" title="最小化" aria-label="最小化" onClick={() => window.vibeHarness?.controlWindow("minimize")}><LuMinus size={15} /></button>
        <button className="window-control" title={maximized ? "还原" : "最大化"} aria-label={maximized ? "还原" : "最大化"} onClick={() => window.vibeHarness?.controlWindow("toggle-maximize")}><LuSquare size={12} /></button>
        <button className="window-control window-control--close" title="关闭" aria-label="关闭" onClick={() => window.vibeHarness?.controlWindow("close")}><LuX size={15} /></button>
      </div>}
    </header>
    <div className="mc-body">
      <nav className="mc-rail" aria-label="主导航">
        {navItems.map(([id, Icon, label]) => <button key={id} className="mc-rail__btn" data-active={view === id} title={label} aria-label={label} onClick={() => setView(id)}><Icon size={18} /></button>)}
        <div className="mc-rail__foot"><button className="mc-rail__btn" title="帮助" aria-label="帮助"><LuCircleHelp size={18} /></button></div>
      </nav>
      <div className="mc-columns">
        <aside className="mc-listcol">
          <section className="mc-panel mc-panel--conversations">
            <div className="conv-head"><span>工作区</span><button className="icon-btn" title="新建对话" onClick={() => void createSession()}><LuSquarePen size={16} /></button></div>
            <button className="workspace-row"><LuChevronDown size={14} /><span>当前工作区</span></button>
            <div className="session-label"><span>最近对话</span><button className="icon-btn" title="新建对话" onClick={() => void createSession()}><LuPlus size={15} /></button></div>
            <div className="session-list">
              {sessions.map((item) => <button key={item.id} className="session-row" data-active={item.id === session?.id} onClick={() => void selectSession(item.id)}>
                <span className="session-title">{item.messages.find((message) => message.role === "user")?.content.slice(0, 48) || "新对话"}</span>
                <span className="session-date">{new Date(item.updatedAt).toLocaleDateString()}</span>
              </button>)}
            </div>
            <div className="session-footer"><span className="avatar">V</span><span>VibeHarness</span><button className="icon-btn" title="设置" onClick={() => setView("settings")}><LuSettings size={16} /></button></div>
          </section>
        </aside>
        <main className="mc-panel mc-panel--content">
          {view === "chat" ? <>
            <header className="mc-header"><div className="mc-header__bar">
              <div className="mc-header__titles"><span className="mc-header__name">{session?.messages.find((message) => message.role === "user")?.content.slice(0, 60) || "新对话"}</span><span className="mc-header__cwd">{status}</span></div>
              <div className="mc-header__actions"><label className="model-select"><span>{model.split("/")[0] || "Model"}</span><select value={model} onChange={(event) => { setModel(event.target.value); localStorage.setItem("vibeharness.model", event.target.value); }} aria-label="选择模型">{models.map((item) => <option key={item.id} value={item.id}>{item.displayName}</option>)}</select><LuChevronDown size={13} /></label><button className="icon-btn" title="搜索会话"><LuSearch size={16} /></button><button className="icon-btn" title="切换检查器" onClick={() => setInspector((value) => !value)}><LuPanelRight size={16} /></button></div>
            </div></header>
            <div className="mc-chatflow" data-empty={empty}>
              <div className="mc-streamwrap" ref={streamRef}>
                {empty ? <div className="mc-empty"><div className="empty-mark">V</div><h1>今天想构建什么？</h1><p>描述任务，Agent 会使用当前工作区中的工具协助你。</p></div> : <div className="mc-stream">
                  {session?.messages.map((message, index) => <article className={`message message--${message.role}`} key={`${index}-${message.role}`}>
                    <div className="message-author">{message.role === "user" ? "你" : message.role === "assistant" ? "VibeHarness" : `工具 · ${message.name ?? "result"}`}</div>
                    <div className="message-content">{message.content}</div>
                  </article>)}
                  {events.map((event, index) => <EventCard key={`${index}-${String(event.type)}`} event={event} />)}
                  {busy && <div className="thinking"><span /> Agent 正在处理</div>}
                </div>}
              </div>
              {approvals.length > 0 && <div className="approval-stack">{approvals.map((approval) => <section className="approval-card" key={approval.approvalId}>
                <div className="approval-title"><LuShieldAlert size={17} /><strong>需要批准：{approval.tool}</strong></div><pre>{JSON.stringify(approval.arguments, null, 2)}</pre>
                <div className="approval-actions"><button className="btn-quiet" onClick={() => void decide(approval, false)}>拒绝</button><button className="btn-primary" onClick={() => void decide(approval, true)}><LuCheck size={14} /> 允许一次</button></div>
              </section>)}</div>}
              <div className="mc-composerwrap"><div className="mc-composer">
                <textarea ref={textareaRef} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }} placeholder="描述你想完成的任务…" rows={3} />
                <div className="composer-bottom"><span><LuFileText size={14} /> 工具调用会按权限策略请求审批</span><button className="send-btn" disabled={!draft.trim() || busy} onClick={() => void send()} title="发送"><LuArrowUp size={18} /></button></div>
              </div><div className="composer-hint">Enter 发送 · Shift + Enter 换行</div></div>
            </div>
          </> : <section className="feature-view"><div className="feature-icon">{view === "settings" ? <LuSettings /> : view === "git" ? <LuGitBranch /> : view === "plugins" ? <LuBlocks /> : view === "automation" ? <LuAlarmClock /> : <LuWorkflow />}</div><h1>{navItems.find(([id]) => id === view)?.[2]}</h1><p>此工作区正在接入 MeowCode 的对应产品能力。</p><div className="feature-card"><strong>Agent Runtime 在线</strong><span>当前页面骨架已接入 VibeHarness 内核；此功能页将在能力移植过程中逐项补齐。</span></div></section>}
        </main>
        {inspector && view === "chat" && <aside className="mc-panel mc-panel--inspector">
          <div className="inspector-head"><div><span className="inspector-eyebrow">SESSION INSPECTOR</span><h2>运行详情</h2></div><button className="icon-btn" title="关闭检查器" onClick={() => setInspector(false)}><LuX size={16} /></button></div>
          <section className="inspector-section"><h3>模型</h3><div className="inspector-row"><span>Provider</span><strong>{model.split("/")[0] || "未选择"}</strong></div><div className="inspector-row"><span>Model</span><strong>{models.find((item) => item.id === model)?.displayName ?? model ?? "—"}</strong></div></section>
          <section className="inspector-section"><h3>执行轨迹</h3>{events.length ? events.map((event, index) => <EventCard compact key={index} event={event} />) : <p className="muted-note">发送消息后，这里会显示工具调用和运行事件。</p>}</section>
          <section className="inspector-section"><h3>安全策略</h3><div className="policy-row"><LuShieldAlert size={15} /><span>写入与执行操作需要宿主批准</span></div></section>
        </aside>}
      </div>
    </div>
  </div>;
}

function EventCard({ event, compact = false }: { event: AgentEvent; compact?: boolean }) {
  const type = String(event.type ?? "event");
  if (type === "text_delta") return <div className="message message--assistant"><div className="message-author">VibeHarness</div><div className="message-content">{String(event.text ?? "")}</div></div>;
  if (type === "tool_result") return <details className={`tool-event ${compact ? "tool-event--compact" : ""}`}><summary><LuCheck size={14} /> {String(event.tool ?? "Tool")} <span>已完成</span></summary><pre>{String(event.result ?? "")}</pre></details>;
  if (type === "tool_start") return <div className="tool-event tool-event--running"><summary><LuArrowDown size={14} /> {String(event.tool ?? "Tool")} <span>运行中</span></summary></div>;
  if (type === "error") return <div className="error-event">{String((event.error as { message?: string })?.message ?? "运行错误")}</div>;
  return <div className="event-note">{type === "done" ? "本轮完成" : type === "budget_exhausted" ? "已达到预算限制" : type}</div>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
