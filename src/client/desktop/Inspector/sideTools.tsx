import { useEffect, useRef, useState, type FormEvent } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import "./sideTools.css";

type SideMessage = { role: string; content: unknown; createdAt?: string };
type SideSession = { id: string; messages?: SideMessage[] };

async function request<T>(url: string, init?: RequestInit, workspace?: string): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.headers ?? {}),
      ...(workspace ? { "x-vibeharness-workspace": workspace } : {}),
      ...(init?.body ? { "content-type": "application/json" } : {}),
    },
  });
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  return await response.json() as T;
}

export function TerminalPanel({ workspace }: { workspace: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !window.vibeHarness) return;
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: "ui-monospace, Consolas, 'Cascadia Mono', monospace",
      scrollback: 5000,
      theme: { background: "#111315", foreground: "#e6e9ef" },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);
    let id: string | null = null;
    let disposed = false;
    const sync = () => {
      if (container.clientWidth < 40 || container.clientHeight < 40) return;
      try { fit.fit(); } catch { return; }
      if (id) void window.vibeHarness?.terminal.resize(id, terminal.cols, terminal.rows);
    };
    sync();
    void window.vibeHarness.terminal.create({ cwd: workspace, cols: terminal.cols, rows: terminal.rows })
      .then((created) => {
        if (disposed) { void window.vibeHarness?.terminal.kill(created.id); return; }
        id = created.id;
        sync();
        terminal.focus();
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
    const data = window.vibeHarness.terminal.onData((chunk) => {
      if (chunk.id === id) terminal.write(chunk.data);
    });
    const exit = window.vibeHarness.terminal.onExit((event) => {
      if (event.id === id) terminal.writeln("\r\n\x1b[90m终端会话已结束。\x1b[0m");
    });
    const input = terminal.onData((value) => { if (id) void window.vibeHarness?.terminal.write(id, value); });
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    return () => {
      disposed = true;
      observer.disconnect();
      data();
      exit();
      input.dispose();
      if (id) void window.vibeHarness?.terminal.kill(id);
      terminal.dispose();
    };
  }, [workspace]);
  return <section className="side-tool-panel side-tool-terminal" aria-label="终端">
    <header><strong>终端</strong><span title={workspace}>{workspace}</span></header>
    {error && <div className="side-tool-error" role="alert">终端启动失败：{error}</div>}
    <div className="side-tool-terminal__viewport" ref={containerRef} />
  </section>;
}

export function SideChatPanel({ workspace }: { workspace: string }) {
  const [session, setSession] = useState<SideSession | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const key = `vibeharness.sidechat.${workspace.toLocaleLowerCase()}`;
    const stored = localStorage.getItem(key);
    let cancelled = false;
    void (async () => {
      try {
        if (stored) {
          const loaded = await request<{ session: SideSession }>(`/api/sessions/${encodeURIComponent(stored)}`, undefined, workspace);
          if (!cancelled) setSession(loaded.session);
        } else {
          const created = await request<{ session: SideSession }>("/api/sessions", { method: "POST", body: "{}" }, workspace);
          await request(`/api/sessions/${encodeURIComponent(created.session.id)}`, {
            method: "PATCH",
            body: JSON.stringify({ title: "侧边聊天" }),
          }, workspace);
          if (!cancelled) {
            localStorage.setItem(key, created.session.id);
            setSession(created.session);
          }
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      }
    })();
    return () => { cancelled = true; };
  }, [workspace]);

  useEffect(() => { bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight }); }, [session?.messages, busy]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || !session || busy) return;
    setBusy(true);
    setError("");
    setDraft("");
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-vibeharness-workspace": workspace },
        body: JSON.stringify({ message, permissionMode: "read-only", sessionMode: "default" }),
      });
      if (!response.ok || !response.body) throw new Error((await response.text()) || `HTTP ${response.status}`);
      const reader = response.body.getReader();
      while (!(await reader.read()).done) { /* consume the run stream until the turn is durable */ }
      const loaded = await request<{ session: SideSession }>(`/api/sessions/${encodeURIComponent(session.id)}`, undefined, workspace);
      setSession(loaded.session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  return <section className="side-tool-panel side-tool-chat" aria-label="侧边聊天">
    <header><strong>侧边聊天</strong><span>独立会话 · 只读工具权限</span></header>
    <div className="side-tool-chat__messages" ref={bodyRef}>
      {(session?.messages ?? []).map((item, index) => <article className={`side-tool-chat__message is-${item.role}`} key={`${item.createdAt ?? "message"}-${index}`}>
        <small>{item.role === "user" ? "你" : "Agent"}</small>
        <div>{typeof item.content === "string" ? item.content : JSON.stringify(item.content)}</div>
      </article>)}
      {!session && !error && <p className="side-tool-chat__empty">正在准备独立会话…</p>}
      {busy && <p className="side-tool-chat__empty">Agent 正在回复…</p>}
    </div>
    {error && <div className="side-tool-error" role="alert">{error}</div>}
    <form onSubmit={(event) => void send(event)}>
      <textarea value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="向 Agent 发送侧边消息…" rows={3} disabled={!session || busy} />
      <button type="submit" disabled={!session || busy || !draft.trim()}>{busy ? "发送中…" : "发送"}</button>
    </form>
  </section>;
}
