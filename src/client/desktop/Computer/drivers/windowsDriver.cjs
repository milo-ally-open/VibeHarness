/**
 * Windows ComputerUse Driver.
 *
 * When hosted in Electron (where Windows denies SendInput/SetCursorPos with GLE=5
 * inside Chromium's executable), delegates Win32 FFI execution and physical Esc
 * monitoring to a persistent Bun native child process (`win32Worker.cjs`).
 * When executed directly inside Bun, runs `win32Core.cjs` in-process cleanly.
 */
const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");
const { createWin32Core } = require("./win32Core.cjs");

const WORKER_READY_TIMEOUT_MS = 10_000;
const WORKER_COMMAND_TIMEOUT_MS = 15_000;

function createWindowsDriver(options = {}) {
  const shouldUseDirectCore = Boolean(process.versions?.bun) && !options.forceWorker;
  if (shouldUseDirectCore) {
    return createWin32Core();
  }

  let worker = null;
  let readyPromise = null;
  let seq = 0;
  let onEscCallback = typeof options.onEsc === "function" ? options.onEsc : null;
  const pending = new Map();

  function resolveBunExecutable() {
    if (typeof options.getBunExecutable === "function") {
      const resolved = options.getBunExecutable();
      if (resolved) return resolved;
    }
    return options.bunExecutable || process.env.VIBEHARNESS_BUN_EXECUTABLE || "bun";
  }

  function rejectAllPending(error) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  function ensureWorker() {
    if (worker && worker.exitCode === null && readyPromise) {
      return readyPromise;
    }
    readyPromise = new Promise((resolve, reject) => {
      const bunBin = resolveBunExecutable();
      const workerScript = path.join(__dirname, "win32Worker.cjs");
      const child = spawn(bunBin, [workerScript], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      worker = child;
      let stderrTail = "";
      let isReady = false;
      const readyTimer = setTimeout(() => {
        if (!isReady) {
          try { child.kill(); } catch {}
          reject(new Error(`Win32 native worker timed out starting.${stderrTail ? ` (${stderrTail.trim()})` : ""}`));
        }
      }, WORKER_READY_TIMEOUT_MS);

      const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (msg.ready) {
          isReady = true;
          clearTimeout(readyTimer);
          resolve(child);
          return;
        }
        if (msg.event === "esc_pressed") {
          try { onEscCallback?.("worker-esc"); } catch {}
          return;
        }
        if (msg.id !== undefined && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          entry.resolve(msg);
        }
      });

      child.stderr.on("data", (chunk) => {
        stderrTail = `${stderrTail}${chunk.toString()}`.slice(-2000);
      });

      child.once("error", (err) => {
        clearTimeout(readyTimer);
        if (worker === child) {
          worker = null;
          readyPromise = null;
        }
        const wrapped = new Error(`Failed to launch Win32 native worker: ${err.message}`);
        if (!isReady) reject(wrapped);
        rejectAllPending(wrapped);
      });

      child.once("exit", (code) => {
        clearTimeout(readyTimer);
        if (worker === child) {
          worker = null;
          readyPromise = null;
        }
        const err = new Error(`Win32 native worker exited (${code ?? "null"}).${stderrTail ? ` ${stderrTail.trim()}` : ""}`);
        if (!isReady) reject(err);
        rejectAllPending(err);
      });
    });
    return readyPromise;
  }

  async function sendWorkerCommand(command, timeoutMs = WORKER_COMMAND_TIMEOUT_MS) {
    const child = await ensureWorker();
    const id = ++seq;
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: "Windows input operation timed out." });
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      child.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
    });
  }

  return {
    usesPhysicalCoords: true,
    setOnEsc(cb) {
      onEscCallback = typeof cb === "function" ? cb : null;
    },
    async execute(command) {
      return await sendWorkerCommand(command);
    },
    async enterTakeoverCursor() {
      await sendWorkerCommand({ op: "session_enter" }).catch(() => undefined);
    },
    async exitTakeoverCursor() {
      if (!worker || worker.exitCode !== null) return;
      await sendWorkerCommand({ op: "session_exit" }).catch(() => undefined);
    },
    async releaseAllModifiers() {
      if (!worker || worker.exitCode !== null) return;
      await sendWorkerCommand({ op: "release_modifiers" }).catch(() => undefined);
    },
    async suppressEsc(ms = 260) {
      if (!worker || worker.exitCode !== null) return;
      await sendWorkerCommand({ op: "suppress_esc", ms }).catch(() => undefined);
    },
    async abortWorker() {
      if (!worker || worker.exitCode !== null) return;
      await sendWorkerCommand({ op: "abort" }).catch(() => undefined);
    },
    dispose() {
      if (worker && worker.exitCode === null) {
        try {
          worker.stdin.write(`${JSON.stringify({ id: ++seq, op: "session_exit" })}\n`);
          worker.stdin.end();
        } catch {}
        const target = worker;
        const killTimer = setTimeout(() => {
          try { if (target.exitCode === null) target.kill(); } catch {}
        }, 120);
        killTimer.unref?.();
      }
      worker = null;
      readyPromise = null;
      rejectAllPending(new Error("Windows driver disposed."));
    },
  };
}

module.exports = { createWindowsDriver };
