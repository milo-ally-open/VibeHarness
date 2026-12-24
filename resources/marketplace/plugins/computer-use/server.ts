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
    description: "Control the desktop mouse (move, left_click, right_click, double_click, triple_click, middle_click, mouse_down, mouse_up, drag, scroll). By default, coordinates match the latest screenshot pixel dimensions (coordinateSpace='image'); set coordinateSpace='logical' to pass logical screen coordinates.",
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
    description: "List real visible desktop windows (with zOrder and foregroundWindow, filtering minimized/cloaked ghost windows) or focus a window by title substring (pass title='Desktop' to focus the desktop icons).",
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
    description: "Wait a duration (ms) or wait until a window matching windowTitle appears (wait_for_window).",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        ms: { type: "number", default: 500 },
        windowTitle: { type: "string", description: "Optional window title substring to wait for." },
        timeoutMs: { type: "number", default: 10000, description: "Max wait time when waiting for windowTitle." },
      },
      additionalProperties: false,
    },
  },
];

async function executeHostCommand(op: string, args: Record<string, unknown>) {
  if (!HOST_URL || !HOST_TOKEN) {
    const missing = [!HOST_URL ? "VIBEHARNESS_BROWSER_HOST" : "", !HOST_TOKEN ? "VIBEHARNESS_BROWSER_HOST_TOKEN" : ""].filter(Boolean).join(", ");
    return {
      isError: true,
      content: [{
        type: "text",
        text: `ComputerUse bridge unavailable (missing ${missing}). Action required: disable and re-enable the "computer-use" plugin in Marketplace (or restart VibeHarness) to inject a fresh bridge token. Do not retry until re-enabled.`,
      }],
    };
  }
  const payload = op === "mouse"
    ? { op, coordinateSpace: typeof args.coordinateSpace === "string" ? args.coordinateSpace : "image", ...args }
    : { op, ...args };
  const endpoint = new URL("/computer/command", HOST_URL).toString();
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vibeharness-browser-token": HOST_TOKEN,
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      isError: true,
      content: [{
        type: "text",
        text: `ComputerUse bridge unreachable (POST ${endpoint} failed: ${msg}). Retry once, or restart VibeHarness if it persists.`,
      }],
    };
  }
  const result = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.status === 401) {
    return {
      isError: true,
      content: [{
        type: "text",
        text: `ComputerUse bridge authentication failed (HTTP 401 on POST ${endpoint}: ${String(result.error ?? "invalid token")}). The plugin's bridge token is out of sync with the desktop host. Action required: ask the user to disable and re-enable "computer-use" in Marketplace or restart VibeHarness.`,
      }],
    };
  }
  if (!response.ok || !result.ok) {
    return {
      isError: true,
      content: [{ type: "text", text: `ComputerUse error (HTTP ${response.status} on ${endpoint}): ${String(result.error ?? response.statusText)}` }],
    };
  }
  if (op === "screenshot" && typeof result.screenshotBase64 === "string") {
    return {
      content: [
        {
          type: "text",
          text: `Desktop screenshot captured. Image dimensions: ${String(result.imageWidth ?? "?")}x${String(result.imageHeight ?? "?")} (logical screen: ${String(result.logicalWidth ?? "?")}x${String(result.logicalHeight ?? "?")}). Pass screenshot pixel coordinates directly to mouse (default coordinateSpace="image") — no manual scaling needed.`,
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
