/**
 * Computer Use Official MCP Server (Native TypeScript + stdio JSON-RPC 2.0)
 *
 * - mouse / keyboard / windows / wait: executed natively in TypeScript via platform drivers
 *   (e.g. bun:ffi user32.dll + dwmapi.dll on Windows — zero PowerShell/C# compilation).
 * - screenshot & Agent visual cursor overlay: served via the Electron desktop host bridge.
 */
import * as readline from "node:readline";
import { getDesktopDriver } from "./drivers/index.ts";
import type { KeyboardOptions, MouseOptions } from "./drivers/types.ts";

const HOST_URL = process.env.VIBEHARNESS_BROWSER_HOST ?? "";
const HOST_TOKEN = process.env.VIBEHARNESS_BROWSER_HOST_TOKEN ?? "";

interface ScreenMetrics {
  logicalWidth: number;
  logicalHeight: number;
  imageWidth: number;
  imageHeight: number;
  scaleFactor: number;
}

let lastScreenMetrics: ScreenMetrics | undefined;

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
};

const TOOLS = [
  {
    name: "screenshot",
    description:
      "Capture the desktop screen (or a cropped region). Returns image dimensions and logical dimensions; mouse accepts screenshot pixel coordinates directly by default (coordinateSpace='image').",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        region: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
          required: ["x", "y", "width", "height"],
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mouse",
    description:
      "Control the desktop mouse natively (move, left_click, right_click, double_click, triple_click, middle_click, mouse_down, mouse_up, drag, scroll). Uses screenshot pixel coordinates by default (coordinateSpace='image') and returns foregroundWindow / windowUnderCursor feedback.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "move",
            "left_click",
            "right_click",
            "double_click",
            "triple_click",
            "middle_click",
            "mouse_down",
            "mouse_up",
            "drag",
            "scroll",
          ],
        },
        x: { type: "number" },
        y: { type: "number" },
        toX: { type: "number" },
        toY: { type: "number" },
        deltaX: { type: "number" },
        deltaY: { type: "number" },
        button: { type: "string", enum: ["left", "right", "middle"], default: "left" },
        modifiers: { type: "array", items: { type: "string", enum: ["ctrl", "shift", "alt", "meta"] } },
        coordinateSpace: { type: "string", enum: ["image", "logical"], default: "image" },
      },
      required: ["action", "x", "y"],
      additionalProperties: false,
    },
  },
  {
    name: "keyboard",
    description:
      "Type Unicode text, press keys/hotkeys (e.g. ['ctrl', 'c'], ['enter'], ['esc']), or hold/release keys (key_down/key_up). Returns foregroundWindow feedback.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["type", "key", "hotkey", "key_down", "key_up"] },
        text: { type: "string" },
        keys: { type: "array", items: { type: "string" } },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "windows",
    description:
      "List real visible windows (filtering minimized/cloaked ghost windows, including zOrder and foregroundWindow) or focus a window by title substring/handle (pass title='Desktop' to focus desktop icons).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "focus"] },
        title: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "wait",
    description:
      "Wait a fixed duration (ms) or poll until a visible window matching windowTitle appears (wait_for_window).",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        ms: { type: "number", default: 500 },
        windowTitle: { type: "string", description: "Window title substring to wait for." },
        timeoutMs: { type: "number", default: 10000, description: "Max wait time in ms when windowTitle is set." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session",
    description:
      "Enter or exit Codex-style Computer Use takeover mode (displays glowing screen border + Agent cursor and enables user Esc interrupt), or check session status.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["enter", "exit", "status"] },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];

let sessionEntered = false;
let sessionWatchTimer: ReturnType<typeof setInterval> | undefined;

function startSessionInterruptWatch(driver: ReturnType<typeof getDesktopDriver>) {
  if (sessionWatchTimer || !HOST_URL) return;
  sessionWatchTimer = setInterval(async () => {
    if (!sessionEntered) {
      stopSessionInterruptWatch();
      return;
    }
    const status = await callDesktopHost("session_status", {}).catch(() => undefined);
    if (status?.interrupted) {
      driver.exitTakeoverCursor?.();
      sessionEntered = false;
      stopSessionInterruptWatch();
    }
  }, 300);
}

function stopSessionInterruptWatch() {
  if (sessionWatchTimer) {
    clearInterval(sessionWatchTimer);
    sessionWatchTimer = undefined;
  }
}

async function ensureScreenMetrics(): Promise<void> {
  if (lastScreenMetrics || !HOST_URL) return;
  const res = await callDesktopHost("metrics", {}).catch(() => undefined);
  if (res && typeof res.logicalWidth === "number" && typeof res.imageWidth === "number") {
    lastScreenMetrics = {
      logicalWidth: Number(res.logicalWidth),
      logicalHeight: Number(res.logicalHeight),
      imageWidth: Number(res.imageWidth),
      imageHeight: Number(res.imageHeight),
      scaleFactor: Number(res.scaleFactor) > 0 ? Number(res.scaleFactor) : 1,
    };
  }
}

async function ensureSessionAndCheckInterrupt(driver: ReturnType<typeof getDesktopDriver>): Promise<void> {
  if (!HOST_URL) {
    if (!sessionEntered) {
      driver.enterTakeoverCursor?.();
      sessionEntered = true;
    }
    return;
  }
  if (!sessionEntered) {
    driver.enterTakeoverCursor?.();
    await callDesktopHost("session_enter", {}).catch(() => undefined);
    sessionEntered = true;
    startSessionInterruptWatch(driver);
    return;
  }
  const status = await callDesktopHost("session_status", {}).catch(() => undefined);
  if (status?.interrupted) {
    driver.exitTakeoverCursor?.();
    sessionEntered = false;
    stopSessionInterruptWatch();
    await callDesktopHost("session_exit", {}).catch(() => undefined);
    throw new Error(
      "Computer Use was paused because the user pressed Esc. Stop the current action; when the user asks to continue, you can call screenshot/mouse/session(action='enter') again to resume.",
    );
  }
}

async function callDesktopHost(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!HOST_URL) {
    throw new Error(
      "Desktop host bridge unavailable (missing VIBEHARNESS_BROWSER_HOST). Restart VibeHarness or re-enable the plugin.",
    );
  }
  const endpoint = new URL("/computer/command", HOST_URL).toString();
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(HOST_TOKEN ? { "x-vibeharness-browser-token": HOST_TOKEN } : {}),
      },
      body: JSON.stringify({ op, ...args }),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Desktop host bridge unreachable (POST ${endpoint}: ${msg}).`);
  }
  const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || !result.ok) {
    throw new Error(`Desktop host error (HTTP ${response.status} on ${endpoint}): ${String(result.error ?? response.statusText)}`);
  }
  return result;
}

async function hideOverlayBeforeInput(): Promise<void> {
  if (!HOST_URL) return;
  try {
    await fetch(new URL("/computer/command", HOST_URL), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(HOST_TOKEN ? { "x-vibeharness-browser-token": HOST_TOKEN } : {}),
      },
      body: JSON.stringify({ op: "hide_overlay" }),
    });
  } catch {
    // Best-effort hide
  }
}

function notifyOverlayAsync(text: string, x?: number, y?: number, clicking = false) {
  if (!HOST_URL) return;
  void fetch(new URL("/computer/command", HOST_URL), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(HOST_TOKEN ? { "x-vibeharness-browser-token": HOST_TOKEN } : {}),
    },
    body: JSON.stringify({
      op: "overlay",
      text,
      ...(typeof x === "number" && typeof y === "number" ? { x, y, clicking } : {}),
    }),
  }).catch(() => undefined);
}

function toLogicalCoords(rawX: number, rawY: number, coordinateSpace: string): { x: number; y: number } {
  const metrics = lastScreenMetrics;
  let x = Number(rawX) || 0;
  let y = Number(rawY) || 0;
  if (coordinateSpace !== "logical" && metrics && metrics.imageWidth > 0 && metrics.imageHeight > 0) {
    x = (x * metrics.logicalWidth) / metrics.imageWidth;
    y = (y * metrics.logicalHeight) / metrics.imageHeight;
  }
  if (metrics) {
    x = Math.max(0, Math.min(metrics.logicalWidth - 1, Math.round(x)));
    y = Math.max(0, Math.min(metrics.logicalHeight - 1, Math.round(y)));
  } else {
    x = Math.max(0, Math.round(x));
    y = Math.max(0, Math.round(y));
  }
  return { x, y };
}

function toDriverPoint(logicalX: number, logicalY: number, usesPhysical: boolean): { x: number; y: number } {
  const factor = usesPhysical ? (lastScreenMetrics?.scaleFactor || 1) : 1;
  return {
    x: Math.round(logicalX * factor),
    y: Math.round(logicalY * factor),
  };
}

async function handleToolCall(name: string, args: Record<string, unknown>) {
  const driver = getDesktopDriver();
  try {
    switch (name) {
      case "session": {
        const action = String(args.action || "status");
        if (!HOST_URL) {
          return {
            content: [{ type: "text", text: JSON.stringify({ ok: true, active: false, interrupted: false, headless: true }) }],
          };
        }
        if (action === "enter") {
          driver.enterTakeoverCursor?.();
          const res = await callDesktopHost("session_enter", {});
          sessionEntered = true;
          startSessionInterruptWatch(driver);
          return { content: [{ type: "text", text: JSON.stringify(res) }] };
        }
        if (action === "exit") {
          driver.exitTakeoverCursor?.();
          stopSessionInterruptWatch();
          const res = await callDesktopHost("session_exit", {});
          sessionEntered = false;
          return { content: [{ type: "text", text: JSON.stringify(res) }] };
        }
        const res = await callDesktopHost("session_status", {});
        if (res.interrupted) {
          driver.exitTakeoverCursor?.();
          sessionEntered = false;
        }
        return { content: [{ type: "text", text: JSON.stringify(res) }] };
      }
      case "screenshot": {
        await ensureSessionAndCheckInterrupt(driver);
        const result = await callDesktopHost("screenshot", args);
        if (!args.region && typeof result.imageWidth === "number" && typeof result.logicalWidth === "number") {
          lastScreenMetrics = {
            logicalWidth: Number(result.logicalWidth),
            logicalHeight: Number(result.logicalHeight),
            imageWidth: Number(result.imageWidth),
            imageHeight: Number(result.imageHeight),
            scaleFactor: Number(result.scaleFactor) > 0 ? Number(result.scaleFactor) : 1,
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `Desktop screenshot captured. Image: ${String(result.imageWidth ?? "?")}x${String(result.imageHeight ?? "?")} (logical screen: ${String(result.logicalWidth ?? "?")}x${String(result.logicalHeight ?? "?")}, scaleFactor: ${String(result.scaleFactor ?? 1)}). Pass screenshot pixel coordinates directly to mouse (default coordinateSpace="image").`,
            },
            {
              type: "image",
              data: String(result.screenshotBase64),
              mimeType: String(result.mimeType ?? "image/png"),
            },
          ],
        };
      }
      case "mouse": {
        await ensureSessionAndCheckInterrupt(driver);
        await ensureScreenMetrics();
        const coordinateSpace = args.coordinateSpace === "logical" ? "logical" : "image";
        const logical = toLogicalCoords(Number(args.x), Number(args.y), coordinateSpace);
        const physical = toDriverPoint(logical.x, logical.y, driver.usesPhysicalCoords);
        let toPhysical: { toX?: number; toY?: number } = {};
        if (args.toX !== undefined && args.toY !== undefined) {
          const toLogical = toLogicalCoords(Number(args.toX), Number(args.toY), coordinateSpace);
          const mapped = toDriverPoint(toLogical.x, toLogical.y, driver.usesPhysicalCoords);
          toPhysical = { toX: mapped.x, toY: mapped.y };
        }
        const action = String(args.action || "left_click") as MouseOptions["action"];
        await hideOverlayBeforeInput();
        const res = await driver.mouse({
          action,
          x: physical.x,
          y: physical.y,
          ...toPhysical,
          ...(args.deltaX !== undefined ? { deltaX: Math.round(Number(args.deltaX) || 0) } : {}),
          ...(args.deltaY !== undefined ? { deltaY: Math.round(Number(args.deltaY) || 0) } : {}),
          ...(typeof args.button === "string" ? { button: args.button as MouseOptions["button"] } : {}),
          ...(Array.isArray(args.modifiers) ? { modifiers: args.modifiers.map(String) } : {}),
        });
        notifyOverlayAsync(
          "Agent 正在操作桌面鼠标",
          logical.x,
          logical.y,
          action !== "move" && action !== "scroll",
        );
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              ok: true,
              action,
              logicalPos: logical,
              coordinateSpace,
              feedback: res.feedback,
            }),
          }],
        };
      }
      case "keyboard": {
        await ensureSessionAndCheckInterrupt(driver);
        const res = await driver.keyboard({
          action: String(args.action || "type") as KeyboardOptions["action"],
          ...(typeof args.text === "string" ? { text: args.text } : {}),
          ...(Array.isArray(args.keys) ? { keys: args.keys.map(String) } : {}),
        });
        notifyOverlayAsync("Agent 正在输入桌面按键");
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ ok: true, action: args.action, feedback: res.feedback }),
          }],
        };
      }
      case "windows": {
        await ensureScreenMetrics();
        const action = String(args.action || "list");
        const factor = driver.usesPhysicalCoords ? (lastScreenMetrics?.scaleFactor || 1) : 1;
        if (action === "focus") {
          const title = typeof args.title === "string" ? args.title : "";
          if (!title.trim()) {
            return { isError: true, content: [{ type: "text", text: "ComputerUse error: title is required for windows(action='focus')." }] };
          }
          const res = await driver.focusWindow(title);
          if (!res.ok) {
            return { isError: true, content: [{ type: "text", text: `ComputerUse error: ${res.error}` }] };
          }
          return { content: [{ type: "text", text: JSON.stringify(res) }] };
        }
        const listRes = await driver.listWindows();
        const windows = listRes.windows.map((w) => ({
          ...w,
          ...(typeof w.x === "number" ? { x: Math.round(w.x / factor) } : {}),
          ...(typeof w.y === "number" ? { y: Math.round(w.y / factor) } : {}),
          ...(typeof w.width === "number" ? { width: Math.round(w.width / factor) } : {}),
          ...(typeof w.height === "number" ? { height: Math.round(w.height / factor) } : {}),
        }));
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ ok: true, foregroundWindow: listRes.foregroundWindow, windows }),
          }],
        };
      }
      case "wait": {
        const windowTitle = typeof args.windowTitle === "string" ? args.windowTitle.trim() : "";
        if (windowTitle) {
          const needle = windowTitle.toLowerCase();
          const timeoutMs = Math.min(Math.max(Math.round(Number(args.timeoutMs) || 10_000), 200), 30_000);
          const startedAt = Date.now();
          while (Date.now() - startedAt < timeoutMs) {
            const listRes = await driver.listWindows();
            const matched = listRes.windows.find((w) => w.title.toLowerCase().includes(needle));
            if (matched) {
              return {
                content: [{
                  type: "text",
                  text: JSON.stringify({
                    ok: true,
                    waitedMs: Date.now() - startedAt,
                    matchedWindow: matched,
                    foregroundWindow: listRes.foregroundWindow,
                  }),
                }],
              };
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          return {
            isError: true,
            content: [{ type: "text", text: `Timed out after ${timeoutMs}ms waiting for window matching "${windowTitle}".` }],
          };
        }
        const ms = Math.min(Math.max(Math.round(Number(args.ms) || 500), 50), 30_000);
        await new Promise((resolve) => setTimeout(resolve, ms));
        const feedback = await driver.getFeedback();
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, waitedMs: ms, feedback }) }],
        };
      }
      default:
        return { isError: true, content: [{ type: "text", text: `Unknown ComputerUse tool: ${name}` }] };
    }
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text", text: `ComputerUse error: ${error instanceof Error ? error.message : String(error)}` }],
    };
  }
}

function send(message: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(line) as JsonRpcRequest;
  } catch {
    return;
  }
  if (req.id === undefined) return;
  try {
    switch (req.method) {
      case "initialize":
        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "computer_use", version: "2.0.0" },
          },
        });
        break;
      case "ping":
        send({ jsonrpc: "2.0", id: req.id, result: {} });
        break;
      case "tools/list":
        send({ jsonrpc: "2.0", id: req.id, result: { tools: TOOLS } });
        break;
      case "tools/call": {
        const name = String(req.params?.name ?? "");
        const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
        const result = await handleToolCall(name, args);
        send({ jsonrpc: "2.0", id: req.id, result });
        break;
      }
      default:
        send({
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        });
    }
  } catch (error) {
    send({
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
    });
  }
});
