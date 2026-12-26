/**
 * Persistent Bun Win32 native worker spawned by Electron's windowsDriver.cjs.
 * Communicates over NDJSON stdin/stdout and pushes immediate physical Esc events.
 */
const readline = require("node:readline");
const { createWin32Core } = require("./win32Core.cjs");

const core = createWin32Core();
let sessionActive = false;
let abortEpoch = 0;
let suppressEscUntil = 0;
let escWatchTimer = null;

function writeLine(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function stopEscWatch() {
  if (escWatchTimer) {
    clearInterval(escWatchTimer);
    escWatchTimer = null;
  }
}

function startEscWatch() {
  core.resetEscLatch();
  if (escWatchTimer) return;
  escWatchTimer = setInterval(() => {
    if (!sessionActive) return;
    if (Date.now() < suppressEscUntil) {
      core.pollEscPressed();
      return;
    }
    if (core.pollEscPressed()) {
      abortEpoch += 1;
      sessionActive = false;
      stopEscWatch();
      core.releaseAllModifiers();
      core.exitTakeoverCursor();
      writeLine({ event: "esc_pressed" });
    }
  }, 20);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
writeLine({ ready: true });

rl.on("line", async (line) => {
  if (!line.trim()) return;
  let cmd;
  try {
    cmd = JSON.parse(line);
  } catch {
    return;
  }
  const id = cmd.id;
  try {
    switch (cmd.op) {
      case "session_enter":
        sessionActive = true;
        core.enterTakeoverCursor();
        startEscWatch();
        writeLine({ id, ok: true });
        return;
      case "session_exit":
        abortEpoch += 1;
        sessionActive = false;
        stopEscWatch();
        core.releaseAllModifiers();
        core.exitTakeoverCursor();
        writeLine({ id, ok: true });
        return;
      case "suppress_esc":
        suppressEscUntil = Math.max(suppressEscUntil, Date.now() + (Number(cmd.ms) || 260));
        writeLine({ id, ok: true });
        return;
      case "release_modifiers":
        core.releaseAllModifiers();
        writeLine({ id, ok: true });
        return;
      case "abort":
        abortEpoch += 1;
        sessionActive = false;
        stopEscWatch();
        core.releaseAllModifiers();
        core.exitTakeoverCursor();
        writeLine({ id, ok: true });
        return;
      default: {
        const startEpoch = abortEpoch;
        const result = await core.execute(cmd, {
          shouldAbort: () => startEpoch !== abortEpoch,
        });
        writeLine({ id, ...result });
      }
    }
  } catch (error) {
    writeLine({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

rl.on("close", () => {
  sessionActive = false;
  stopEscWatch();
  core.dispose();
  process.exit(0);
});

process.once("SIGINT", () => {
  core.dispose();
  process.exit(0);
});

process.once("SIGTERM", () => {
  core.dispose();
  process.exit(0);
});
