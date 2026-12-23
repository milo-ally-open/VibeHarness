const { expect, test } = require("bun:test");
const { createTerminalSessions } = require("./terminalSessions.cjs");

test("terminal sessions forward output, resize, write and clean up on exit", () => {
  const events = [];
  const callbacks = {};
  const calls = [];
  let exited = false;
  const proc = {
    onData(listener) { callbacks.data = listener; return { dispose() { calls.push("dispose-data"); } }; },
    onExit(listener) { callbacks.exit = listener; return { dispose() { calls.push("dispose-exit"); } }; },
    write(value) { calls.push(["write", value]); },
    resize(cols, rows) { calls.push(["resize", cols, rows]); },
    kill() { calls.push("kill"); if (!exited) { exited = true; callbacks.exit({ exitCode: 0 }); } },
  };
  const sessions = createTerminalSessions({
    emit: (...event) => events.push(event),
    spawn: (...args) => { calls.push(["spawn", ...args]); return proc; },
    env: { SHELL: "/bin/sh" },
    platform: "linux",
  });
  const terminal = sessions.create({ cwd: "/workspace", cols: 90, rows: 30 });
  callbacks.data("hello");
  sessions.write(terminal.id, "ls\r");
  sessions.resize(terminal.id, 100, 40);
  expect(events[0]).toEqual(["data", { id: terminal.id, data: "hello" }]);
  expect(calls.some((call) => Array.isArray(call) && call[0] === "write")).toBe(true);
  expect(calls.some((call) => Array.isArray(call) && call[0] === "resize")).toBe(true);
  sessions.kill(terminal.id);
  expect(events.at(-1)).toEqual(["exit", { id: terminal.id, exitCode: 0 }]);
  expect(() => sessions.write(terminal.id, "x")).toThrow("终端会话已经关闭");
});
