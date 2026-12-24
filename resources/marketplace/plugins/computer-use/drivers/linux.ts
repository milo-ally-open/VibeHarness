import { execFile } from "node:child_process";
import type { DesktopDriver, KeyboardOptions, MouseOptions, WindowDescriptor } from "./types.ts";

function runCmd(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 12_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr?.trim() || error.message));
      else resolve(stdout.trim());
    });
  });
}

export function createLinuxDriver(): DesktopDriver {
  const getFrontWindow = async (): Promise<WindowDescriptor | null> => {
    try {
      const title = await runCmd("xdotool", ["getactivewindow", "getwindowname"]);
      return title ? { title } : null;
    } catch {
      return null;
    }
  };

  return {
    platform: "linux",
    usesPhysicalCoords: false,

    async mouse(options: MouseOptions) {
      const x = String(Math.round(options.x));
      const y = String(Math.round(options.y));
      await runCmd("xdotool", ["mousemove", "--sync", x, y]);
      switch (options.action) {
        case "move":
          break;
        case "left_click":
          await runCmd("xdotool", ["click", "1"]);
          break;
        case "right_click":
          await runCmd("xdotool", ["click", "3"]);
          break;
        case "middle_click":
          await runCmd("xdotool", ["click", "2"]);
          break;
        case "double_click":
          await runCmd("xdotool", ["click", "--repeat", "2", "--delay", "55", "1"]);
          break;
        case "triple_click":
          await runCmd("xdotool", ["click", "--repeat", "3", "--delay", "55", "1"]);
          break;
        case "mouse_down":
          await runCmd("xdotool", ["mousedown", options.button === "right" ? "3" : options.button === "middle" ? "2" : "1"]);
          break;
        case "mouse_up":
          await runCmd("xdotool", ["mouseup", options.button === "right" ? "3" : options.button === "middle" ? "2" : "1"]);
          break;
        case "drag":
          await runCmd("xdotool", [
            "mousedown",
            "1",
            "mousemove",
            "--sync",
            String(Math.round(options.toX ?? options.x)),
            String(Math.round(options.toY ?? options.y)),
            "mouseup",
            "1",
          ]);
          break;
        case "scroll": {
          const dy = Number(options.deltaY) || 0;
          const button = dy >= 0 ? "4" : "5";
          const steps = Math.max(1, Math.min(10, Math.round(Math.abs(dy) / 120) || 1));
          await runCmd("xdotool", ["click", "--repeat", String(steps), button]);
          break;
        }
      }
      return { ok: true, feedback: { foregroundWindow: await getFrontWindow() } };
    },

    async keyboard(options: KeyboardOptions) {
      if (options.action === "type") {
        await runCmd("xdotool", ["type", "--clearmodifiers", "--delay", "4", options.text ?? ""]);
      } else {
        const combo = (options.keys ?? []).map((k) => k.trim()).join("+");
        const verb = options.action === "key_down" ? "keydown" : options.action === "key_up" ? "keyup" : "key";
        await runCmd("xdotool", [verb, ...(verb === "key" ? ["--clearmodifiers"] : []), combo]);
      }
      return { ok: true, feedback: { foregroundWindow: await getFrontWindow() } };
    },

    async listWindows() {
      const fg = await getFrontWindow();
      const out = await runCmd("wmctrl", ["-lG"]);
      const windows: WindowDescriptor[] = out
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((line, idx) => {
          const parts = line.trim().split(/\s+/);
          const title = parts.slice(7).join(" ");
          return {
            zOrder: idx,
            handle: parts[0],
            isForeground: fg?.title === title,
            x: Number(parts[2]) || 0,
            y: Number(parts[3]) || 0,
            width: Number(parts[4]) || 0,
            height: Number(parts[5]) || 0,
            title,
          };
        });
      return { ok: true, foregroundWindow: fg, windows };
    },

    async focusWindow(titleOrHandle: string) {
      await runCmd("wmctrl", ["-a", titleOrHandle.trim()]);
      const fg = await getFrontWindow();
      return { ok: true, focused: fg, feedback: { foregroundWindow: fg } };
    },

    async getFeedback() {
      return { foregroundWindow: await getFrontWindow() };
    },
  };
}
