/**
 * Computer Use Official MCP Server (stdio JSON-RPC 2.0)
 *
 * Exposes human-aligned desktop GUI automation tools backed by the cross-platform ComputerUse host.
 */
import * as readline from "node:readline";

const HOST_URL = process.env.VIBEHARNESS_BROWSER_HOST ?? "";
const HOST_TOKEN = process.env.VIBEHARNESS_BROWSER_HOST_TOKEN ?? "";

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
};

const TOOLS = [
  {
    name: "screenshot",
    description: "Capture the desktop screen (or a cropped region) and return logical screen dimensions for mouse coordinates.",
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
    description: "Control the desktop mouse in logical screen coordinates: move, left_click, right_click, double_click, triple_click, middle_click, mouse_down, mouse_up, drag, scroll, with optional modifiers.",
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
      },
      required: ["action", "x", "y"],
      additionalProperties: false,
    },
  },
  {
    name: "keyboard",
    description: "Type Unicode text, press keys/hotkeys (e.g. ['ctrl', 'c'], ['esc']), or hold/release keys (key_down/key_up).",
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
    description: "List visible desktop windows with their logical bounds or focus a window by title substring.",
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
    description: "Wait a short duration (ms) between desktop GUI actions.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        ms: { type: "number", default: 500 },
      },
      additionalProperties: false,
    },
  },
];

async function executeHostCommand(op: string, args: Record<string, unknown>) {
  if (!HOST_URL || !HOST_TOKEN) {
    return {
      isError: true,
      content: [{ type: "text", text: "Desktop ComputerUse host is not connected." }],
    };
  }
  const response = await fetch(new URL("/computer/command", HOST_URL), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-vibeharness-browser-token": HOST_TOKEN,
    },
    body: JSON.stringify({ op, ...args }),
  });
  const result = await response.json() as Record<string, unknown>;
  if (!response.ok || !result.ok) {
    return {
      isError: true,
      content: [{ type: "text", text: `ComputerUse error: ${String(result.error ?? response.statusText)}` }],
    };
  }
  if (op === "screenshot" && typeof result.screenshotBase64 === "string") {
    return {
      content: [
        {
          type: "text",
          text: `Desktop screenshot captured. Logical screen: ${String(result.logicalWidth ?? "?")}x${String(result.logicalHeight ?? "?")}, image: ${String(result.imageWidth ?? "?")}x${String(result.imageHeight ?? "?")} (use logical screen coordinates for mouse).`,
        },
        { type: "image", data: result.screenshotBase64, mimeType: String(result.mimeType ?? "image/png") },
      ],
    };
  }
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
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
            serverInfo: { name: "computer_use", version: "1.0.0" },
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
        const result = await executeHostCommand(name, args);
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
      error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
    });
  }
});
