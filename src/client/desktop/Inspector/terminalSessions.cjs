const path = require("node:path");

function createTerminalSessions({ emit, spawn: spawnImpl, env = process.env, platform = process.platform }) {
  const sessions = new Map();
  let sequence = 0;

  function create({ cwd, cols = 80, rows = 24 } = {}) {
    let spawn = spawnImpl;
    if (!spawn) {
      try { spawn = require("node-pty").spawn; }
      catch (error) { throw new Error(`终端不可用：node-pty 加载失败（${error?.message ?? error}）`); }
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
      ...(platform === "win32" ? { useConpty: true } : {}),
    });
    const id = `terminal-${++sequence}-${Date.now().toString(36)}`;
    const entry = { id, proc, cwd: resolvedCwd, disposables: [] };
    entry.disposables.push(proc.onData((data) => emit("data", { id, data })));
    entry.disposables.push(proc.onExit((event) => {
      emit("exit", { id, exitCode: event.exitCode });
      for (const disposable of entry.disposables) disposable.dispose();
      sessions.delete(id);
    }));
    sessions.set(id, entry);
    return { id, cwd: resolvedCwd };
  }

  function get(id) {
    const entry = sessions.get(id);
    if (!entry) throw new Error("终端会话已经关闭。");
    return entry;
  }

  return {
    create,
    write(id, data) {
      if (typeof data !== "string") throw new TypeError("终端输入必须是文本。");
      get(id).proc.write(data);
    },
    resize(id, cols, rows) {
      get(id).proc.resize(Math.max(20, Math.floor(Number(cols) || 80)), Math.max(5, Math.floor(Number(rows) || 24)));
    },
    kill(id) {
      const entry = sessions.get(id);
      if (!entry) return false;
      entry.proc.kill();
      return true;
    },
    close() {
      for (const entry of sessions.values()) entry.proc.kill();
      sessions.clear();
    },
  };
}

module.exports = { createTerminalSessions };
