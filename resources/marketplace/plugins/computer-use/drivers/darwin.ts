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

export function createDarwinDriver(): DesktopDriver {
  const getFrontApp = async (): Promise<WindowDescriptor | null> => {
    try {
      const title = await runCmd("osascript", [
        "-e",
        'tell application "System Events" to get name of first application process whose frontmost is true',
      ]);
      return title ? { title } : null;
    } catch {
      return null;
    }
  };

  return {
    platform: "darwin",
    usesPhysicalCoords: false,

    async mouse(options: MouseOptions) {
      const x = Math.round(options.x);
      const y = Math.round(options.y);
      const pt = `${x},${y}`;
      switch (options.action) {
        case "move":
          await runCmd("cliclick", [`m:${pt}`]);
          break;
        case "left_click":
          await runCmd("cliclick", [`c:${pt}`]);
          break;
        case "double_click":
          await runCmd("cliclick", [`dc:${pt}`]);
          break;
        case "triple_click":
          await runCmd("cliclick", [`tc:${pt}`]);
          break;
        case "right_click":
          await runCmd("cliclick", [`rc:${pt}`]);
          break;
        case "mouse_down":
          await runCmd("cliclick", [`dd:${pt}`]);
          break;
        case "mouse_up":
          await runCmd("cliclick", [`du:${pt}`]);
          break;
        case "drag":
          await runCmd("cliclick", [`dd:${pt}`, `du:${Math.round(options.toX ?? x)},${Math.round(options.toY ?? y)}`]);
          break;
        default:
          await runCmd("cliclick", [`m:${pt}`]);
          break;
      }
      return { ok: true, feedback: { foregroundWindow: await getFrontApp() } };
    },

    async keyboard(options: KeyboardOptions) {
      if (options.action === "type") {
        await runCmd("osascript", [
          "-e",
          `tell application "System Events" to keystroke ${JSON.stringify(options.text ?? "")}`,
        ]);
      } else if (options.keys?.length) {
        const key = options.keys[options.keys.length - 1] ?? "";
        await runCmd("cliclick", [`kp:${key}`]);
      }
      return { ok: true, feedback: { foregroundWindow: await getFrontApp() } };
    },

    async listWindows() {
      const fg = await getFrontApp();
      const out = await runCmd("osascript", [
        "-e",
        'tell application "System Events" to get name of every application process whose visible is true',
      ]);
      const windows: WindowDescriptor[] = out
        .split(",")
        .map((s, idx) => ({ zOrder: idx, title: s.trim(), isForeground: fg?.title === s.trim() }))
        .filter((w) => w.title);
      return { ok: true, foregroundWindow: fg, windows };
    },

    async focusWindow(titleOrHandle: string) {
      const target = titleOrHandle.trim().toLowerCase() === "desktop" ? "Finder" : titleOrHandle.trim();
      await runCmd("osascript", ["-e", `tell application ${JSON.stringify(target)} to activate`]);
      const fg = await getFrontApp();
      return { ok: true, focused: fg, feedback: { foregroundWindow: fg } };
    },

    async getFeedback() {
      return { foregroundWindow: await getFrontApp() };
    },
  };
}
