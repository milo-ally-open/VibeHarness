import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { LuArrowUp, LuFolder, LuShield } from "react-icons/lu";
import { ComposerFrame } from "../Chat/module.js";
import { ModelSelector, type SelectableModel } from "../Models/module.js";
import { translate } from "../I18n/i18n.js";
import "@xterm/xterm/css/xterm.css";
import "./sideTools.css";

function defaultEffortFor(entry: SelectableModel | undefined): string {
  if (!entry) return "";
  const levels = entry.reasoningEfforts ?? [];
  if (levels.length === 0) return "";
  try {
    const saved = JSON.parse(localStorage.getItem("vibeharness.reasoningEfforts") ?? "{}") as Record<string, unknown>;
    const preferred = saved[entry.id];
    if (typeof preferred === "string" && levels.some((level) => level.value === preferred)) return preferred;
  } catch { /* ignore malformed saved preferences */ }
  return entry.recommendedReasoningEffort ?? levels[0]?.value ?? "";
}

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
      if (event.id === id) terminal.writeln(`\r\n\x1b[90m${translate("tool.terminalEnded")}\x1b[0m`);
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
  return <section className="side-tool-panel side-tool-terminal" aria-label={translate("tool.terminal")}>
    <header><strong>{translate("tool.terminal")}</strong><span title={workspace}>{workspace}</span></header>
    {error && <div className="side-tool-error" role="alert">{translate("tool.terminalStartError", { error })}</div>}
    <div className="side-tool-terminal__viewport" ref={containerRef} />
  </section>;
}

export function SideChatPanel({ workspace }: { workspace: string }) {
  const [session, setSession] = useState<SideSession | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [models, setModels] = useState<SelectableModel[]>([]);
  const [model, setModel] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState("");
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
            body: JSON.stringify({ title: translate("tool.sideChat") }),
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

  useEffect(() => {
    let cancelled = false;
    void request<{ models: SelectableModel[] }>("/api/models", undefined, workspace)
      .then(({ models: available }) => {
        if (cancelled) return;
        setModels(available);
        const preferred = localStorage.getItem("vibeharness.model");
        const active = available.find((entry) => entry.id === preferred) ?? available[0];
        if (active) {
          setModel(active.id);
          setReasoningEffort(defaultEffortFor(active));
        }
      })
      .catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { cancelled = true; };
  }, [workspace]);

  useEffect(() => { bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight }); }, [session?.messages, busy]);

  async function send() {
    const message = draft.trim();
    if (!message || !session || busy) return;
    setBusy(true);
    setError("");
    setDraft("");
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-vibeharness-workspace": workspace },
        body: JSON.stringify({ message, permissionMode: "read-only", sessionMode: "default", model, reasoningEffort }),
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

  return <section className="side-tool-panel side-tool-chat" aria-label={translate("tool.sideChat")}>
    <header><strong>{translate("tool.sideChat")}</strong><span>{translate("tool.sideChatScope")}</span></header>
    <div className="side-tool-chat__messages" ref={bodyRef}>
      {(session?.messages ?? []).map((item, index) => <article className={`side-tool-chat__message is-${item.role}`} key={`${item.createdAt ?? "message"}-${index}`}>
        <small>{item.role === "user" ? translate("tool.you") : "Agent"}</small>
        <div>{typeof item.content === "string" ? item.content : JSON.stringify(item.content)}</div>
      </article>)}
      {!session && !error && <p className="side-tool-chat__empty">{translate("tool.preparingChat")}</p>}
      {busy && <p className="side-tool-chat__empty">{translate("tool.agentReplying")}</p>}
    </div>
    {error && <div className="side-tool-error" role="alert">{error}</div>}
    <div className="mc-composerwrap side-tool-chat__composerwrap">
      <ComposerFrame className="side-tool-chat__composer" disabled={!session || busy}>
        <div className="mc-composer__context" aria-label={translate("tool.workspace")}>
          <span className="mc-composer__projpill"><span className="mc-composer__projicon" aria-hidden="true"><LuFolder size={15} /></span><span className="mc-composer__projname mc-truncate">{workspace.split(/[\\/]/).at(-1) || workspace}</span></span>
        </div>
        <textarea
          className="mc-composer__input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder={translate("chat.composerPlaceholder")}
          rows={3}
          disabled={!session || busy}
        />
        <div className="mc-composer__bar">
          <div className="mc-composer__left"><span className="mc-composer__access" data-mode="read-only" title={translate("tool.readOnlyTitle")}><LuShield size={15} /><span className="mc-composer__pilllabel">{translate("tool.readOnly")}</span></span></div>
          <div className="mc-composer__right">
            <ModelSelector
              models={models}
              selectedId={model}
              reasoningEffort={reasoningEffort}
              onSelect={(next) => {
                setModel(next);
                setReasoningEffort(defaultEffortFor(models.find((entry) => entry.id === next)));
              }}
              onReasoningEffortChange={setReasoningEffort}
              onManage={() => {}}
              showManage={false}
            />
            <button
              className="mc-sendbtn"
              type="button"
              aria-label={translate(busy ? "tool.sending" : "tool.send")}
              title={translate(busy ? "tool.sending" : "tool.send")}
              disabled={!session || busy || !draft.trim()}
              onClick={() => void send()}
            ><LuArrowUp size={17} /></button>
          </div>
        </div>
      </ComposerFrame>
    </div>
  </section>;
}
