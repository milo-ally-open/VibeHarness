/**
 * Computer Use Official MCP Server (Unified Host Bridge + Cross-Platform Fallback)
 *
 * When running inside VibeHarness Desktop (VIBEHARNESS_BROWSER_HOST set):
 * - All Computer Use operations (session, screenshot, mouse, keyboard, windows, wait)
 *   execute through the Electron main-process ComputerHostController so cursor takeover,
 *   glowing borders, Esc interrupt detection, modifier cleanup, and active-run abort
 *   share a single authoritative state machine with zero split-brain races.
 *
 * When running standalone without a desktop host (!VIBEHARNESS_BROWSER_HOST):
 * - Executes input/window actions directly via native TypeScript drivers (`drivers/`).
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
      "Capture the desktop screen (or a cropped region). Auto-enters Computer Use takeover mode with glowing borders and Esc interrupt support. Pass screenshot pixel coordinates directly to mouse (default coordinateSpace='image').",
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
      "Type Unicode text, press keys/hotkeys (e.g. ['ctrl', 'c'], ['enter'], ['esc']), or hold/release keys (key_down/key_up). Automatically guards against stuck modifier keys and returns foregroundWindow feedback.",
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
      "Wait a fixed duration (ms) or poll until a visible window matching windowTitle appears. Cancels immediately if the user presses Esc.",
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
      "Enter or exit Codex-style Computer Use takeover mode (glowing screen border + Agent cursor + user Esc exit), or inspect session status. User pressing Esc only exits Computer Use mode without aborting the Agent; Agent may call session(action='enter') again if needed.",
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
    throw new Error(String(result.error ?? response.statusText ?? `HTTP ${response.status}`));
  }
  return result;
}

async function handleToolCallViaHost(name: string, args: Record<string, unknown>) {
  switch (name) {
    case "session": {
      const action = String(args.action || "status");
      const op = action === "enter" ? "session_enter" : action === "exit" ? "session_exit" : "session_status";
      const res = await callDesktopHost(op, {});
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    }
    case "screenshot": {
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
      const result = await callDesktopHost("mouse", {
        ...args,
        coordinateSpace: args.coordinateSpace === "logical" ? "logical" : "image",
      });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    case "keyboard": {
      const result = await callDesktopHost("keyboard", args);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    case "windows": {
      const action = String(args.action || "list");
      if (action === "focus" && !String(args.title || "").trim()) {
        return {
          isError: true,
          content: [{ type: "text", text: "ComputerUse error: title is required for windows(action='focus')." }],
        };
      }
      const result = await callDesktopHost("windows", args);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    case "wait": {
      const result = await callDesktopHost("wait", args);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    default:
      return { isError: true, content: [{ type: "text", text: `Unknown ComputerUse tool: ${name}` }] };
  }
}

async function handleToolCallStandalone(name: string, args: Record<string, unknown>) {
  const driver = getDesktopDriver();
  switch (name) {
    case "session":
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, active: false, takeoverExited: false, interrupted: false, headless: true }) }],
      };
    case "screenshot":
      throw new Error(
        "Desktop host bridge unavailable (missing VIBEHARNESS_BROWSER_HOST). Restart VibeHarness or re-enable the plugin.",
      );
    case "mouse": {
      const action = String(args.action || "left_click") as MouseOptions["action"];
      const res = await driver.mouse({
        action,
        x: Math.round(Number(args.x) || 0),
        y: Math.round(Number(args.y) || 0),
        ...(args.toX !== undefined ? { toX: Math.round(Number(args.toX) || 0) } : {}),
        ...(args.toY !== undefined ? { toY: Math.round(Number(args.toY) || 0) } : {}),
        ...(args.deltaX !== undefined ? { deltaX: Math.round(Number(args.deltaX) || 0) } : {}),
        ...(args.deltaY !== undefined ? { deltaY: Math.round(Number(args.deltaY) || 0) } : {}),
        ...(typeof args.button === "string" ? { button: args.button as MouseOptions["button"] } : {}),
        ...(Array.isArray(args.modifiers) ? { modifiers: args.modifiers.map(String) } : {}),
      });
      if (!res.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: `ComputerUse error: ${res.error ?? "Mouse action failed."}` }],
        };
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ ok: true, action, feedback: res.feedback }),
        }],
      };
    }
    case "keyboard": {
      const res = await driver.keyboard({
        action: String(args.action || "type") as KeyboardOptions["action"],
        ...(typeof args.text === "string" ? { text: args.text } : {}),
        ...(Array.isArray(args.keys) ? { keys: args.keys.map(String) } : {}),
      });
      if (!res.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: `ComputerUse error: ${res.error ?? "Keyboard action failed."}` }],
        };
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ ok: true, action: args.action, feedback: res.feedback }),
        }],
      };
    }
    case "windows": {
      const action = String(args.action || "list");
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
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ ok: true, foregroundWindow: listRes.foregroundWindow, windows: listRes.windows }),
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
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, waitedMs: ms, feedback }) }] };
    }
    default:
      return { isError: true, content: [{ type: "text", text: `Unknown ComputerUse tool: ${name}` }] };
  }
}

async function handleToolCall(name: string, args: Record<string, unknown>) {
  try {
    return HOST_URL
      ? await handleToolCallViaHost(name, args)
      : await handleToolCallStandalone(name, args);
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
            serverInfo: { name: "computer_use", version: "2.1.0" },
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
