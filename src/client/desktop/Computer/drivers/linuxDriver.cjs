const { execFile } = require("node:child_process");

const TIMEOUT_MS = 12_000;

function runCommand(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr?.trim() || error.message));
        return;
      }
      resolve(stdout);
    });
  });
}

function createLinuxDriver() {
  return {
    usesPhysicalCoords: false,
    async execute(payload) {
      if (payload.op === "mouse") {
        const x = String(Math.round(payload.x || 0));
        const y = String(Math.round(payload.y || 0));
        await runCommand("xdotool", ["mousemove", "--sync", x, y]);
        switch (payload.action) {
          case "move":
            break;
          case "left_click":
            await runCommand("xdotool", ["click", "1"]);
            break;
          case "right_click":
            await runCommand("xdotool", ["click", "3"]);
            break;
          case "middle_click":
            await runCommand("xdotool", ["click", "2"]);
            break;
          case "double_click":
            await runCommand("xdotool", ["click", "--repeat", "2", "--delay", "55", "1"]);
            break;
          case "triple_click":
            await runCommand("xdotool", ["click", "--repeat", "3", "--delay", "55", "1"]);
            break;
          case "mouse_down": {
            const btn = payload.button === "right" ? "3" : payload.button === "middle" ? "2" : "1";
            await runCommand("xdotool", ["mousedown", btn]);
            break;
          }
          case "mouse_up": {
            const btn = payload.button === "right" ? "3" : payload.button === "middle" ? "2" : "1";
            await runCommand("xdotool", ["mouseup", btn]);
            break;
          }
          case "drag":
            await runCommand("xdotool", [
              "mousedown",
              "1",
              "mousemove",
              "--sync",
              String(Math.round(payload.toX || 0)),
              String(Math.round(payload.toY || 0)),
              "mouseup",
              "1",
            ]);
            break;
          case "scroll": {
            const dy = Number(payload.deltaY) || 0;
            const button = dy >= 0 ? "4" : "5";
            const steps = Math.max(1, Math.min(10, Math.round(Math.abs(dy) / 120) || 1));
            await runCommand("xdotool", ["click", "--repeat", String(steps), button]);
            break;
          }
          default:
            return { ok: false, error: `Unsupported mouse action: ${payload.action}` };
        }
        return { ok: true };
      }
      if (payload.op === "keyboard") {
        if (payload.action === "type") {
          await runCommand("xdotool", ["type", "--clearmodifiers", "--delay", "4", String(payload.text || "")]);
          return { ok: true };
        }
        if (payload.action === "key_down" || payload.action === "key_up") {
          const op = payload.action === "key_down" ? "keydown" : "keyup";
          const combo = (payload.keys || []).map((k) => String(k).trim()).join("+");
          await runCommand("xdotool", [op, combo]);
          return { ok: true };
        }
        const combo = (payload.keys || []).map((k) => String(k).trim()).join("+");
        await runCommand("xdotool", ["key", "--clearmodifiers", combo]);
        return { ok: true };
      }
      if (payload.op === "windows") {
        if (payload.action === "focus") {
          await runCommand("wmctrl", ["-a", String(payload.title || "")]);
          return { ok: true, focused: { title: String(payload.title || ""), x: 0, y: 0, width: 0, height: 0 } };
        }
        const out = await runCommand("wmctrl", ["-lG"]);
        const windows = out
          .split(/\r?\n/)
          .filter((line) => line.trim())
          .map((line) => {
            const parts = line.trim().split(/\s+/);
            return {
              x: Number(parts[2]) || 0,
              y: Number(parts[3]) || 0,
              width: Number(parts[4]) || 0,
              height: Number(parts[5]) || 0,
              title: parts.slice(7).join(" "),
            };
          });
        return { ok: true, windows };
      }
      return { ok: false, error: `Unsupported op: ${payload.op}` };
    },
    dispose() {},
  };
}

module.exports = { createLinuxDriver };
