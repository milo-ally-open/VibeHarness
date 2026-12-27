const path = require("node:path");
const { translateHost } = require("../I18n/hostI18n.cjs");

function createTerminalSessions({ emit, spawn: spawnImpl, env = process.env, platform = process.platform, getLocale }) {
  const sessions = new Map();
  let sequence = 0;
  const resolveLocale = () => (typeof getLocale === "function" ? getLocale() : "zh-CN");

  function create({ cwd, cols = 80, rows = 24 } = {}) {
    let spawn = spawnImpl;
    if (!spawn) {
      try { spawn = require("node-pty").spawn; }
      catch (error) {
        throw new Error(translateHost(resolveLocale(), "terminal.ptyUnavailable", { error: error?.message ?? error }));
      }
    }
    const resolvedCwd = path.resolve(typeof cwd === "string" && cwd.trim() ? cwd : process.cwd());
    const shell = platform === "win32" ? (env.ComSpec || "cmd.exe") : (env.SHELL || "/bin/sh");
    const args = platform === "win32" ? ["/q"] : [];
    const proc = spawn(shell, args, {
      name: "xterm-256color",
      cols: Math.max(20, Math.floor(Number(cols) || 80)),
      rows: Math.max(5, Math.floor(Number(rows) || 24)),
      cwd: resolvedCwd,
      env: { ...env, TERM: "xterm-256color" },
      ...(platform === "win32" ? { useConpty: true, useConptyDll: true } : {}),
    });
    const id = `terminal-${++sequence}-${Date.now().toString(36)}`;
    const entry = { id, proc, cwd: resolvedCwd, exited: false, disposables: [] };
    entry.disposables.push(proc.onData((data) => emit("data", { id, data })));
    entry.disposables.push(proc.onExit((event) => {
      entry.exited = true;
      emit("exit", { id, exitCode: event.exitCode });
      for (const disposable of entry.disposables) disposable.dispose();
      sessions.delete(id);
    }));
    sessions.set(id, entry);
    return { id, cwd: resolvedCwd };
  }

  function get(id) {
    const entry = sessions.get(id);
    if (!entry) throw new Error(translateHost(resolveLocale(), "terminal.closed"));
    return entry;
  }

  return {
    create,
    write(id, data) {
      if (typeof data !== "string") throw new TypeError(translateHost(resolveLocale(), "terminal.inputMustBeString"));
      get(id).proc.write(data);
    },
    resize(id, cols, rows) {
      get(id).proc.resize(Math.max(20, Math.floor(Number(cols) || 80)), Math.max(5, Math.floor(Number(rows) || 24)));
    },
    kill(id) {
      const entry = sessions.get(id);
      if (!entry || entry.exited) return false;
      try {
        entry.proc.kill();
      } catch {
        // The underlying ConPTY shell may exit concurrently with shutdown.
      }
      return true;
    },
    close() {
      for (const entry of sessions.values()) {
        if (entry.exited) continue;
        try {
          entry.proc.kill();
        } catch {
          // Ignore races while shutting down already-exited ConPTY processes.
        }
      }
      sessions.clear();
    },
  };
}

module.exports = { createTerminalSessions };
