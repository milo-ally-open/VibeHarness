import { memo, useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { translate } from "../I18n/i18n.js";
import "@xterm/xterm/css/xterm.css";
import "./sideTools.css";

export const TerminalPanel = memo(function TerminalPanel({
  workspace,
  folders,
}: {
  workspace: string;
  folders?: ReadonlyArray<{ id: string; alias: string; path: string; readOnly?: boolean }>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [selectedFolderId, setSelectedFolderId] = useState(() => folders?.[0]?.id ?? "");
  const activeFolder = folders?.find((item) => item.id === selectedFolderId) ?? folders?.[0];
  const terminalCwd = activeFolder?.path ?? workspace;
  useEffect(() => {
    if (folders?.length && !folders.some((item) => item.id === selectedFolderId)) {
      setSelectedFolderId(folders[0]!.id);
    }
  }, [folders, selectedFolderId]);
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
    void window.vibeHarness.terminal.create({ cwd: terminalCwd, cols: terminal.cols, rows: terminal.rows })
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
  }, [terminalCwd]);
  return <section className="side-tool-panel side-tool-terminal" aria-label={translate("tool.terminal")}>
    <header>
      <strong>{translate("tool.terminal")}</strong>
      {folders && folders.length > 1 ? (
        <select
          aria-label={translate("tool.terminalFolder")}
          value={activeFolder?.id ?? ""}
          onChange={(event) => setSelectedFolderId(event.target.value)}
        >
          {folders.map((item) => (
            <option key={item.id} value={item.id}>{item.alias}</option>
          ))}
        </select>
      ) : (
        <span title={terminalCwd}>{terminalCwd}</span>
      )}
    </header>
    {error && <div className="side-tool-error" role="alert">{translate("tool.terminalStartError", { error })}</div>}
    <div className="side-tool-terminal__viewport" ref={containerRef} />
  </section>;
});
