/**
 * Browser Use Official MCP Server (stdio JSON-RPC 2.0)
 *
 * Exposes human-aligned atomic browser tools backed by the desktop embedded browser host.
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
    name: "navigate",
    description: "Navigate the embedded browser to an HTTP/HTTPS URL and wait for load.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "HTTP or HTTPS URL." } },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "snapshot",
    description: "Inspect visible interactive elements with ref IDs (e0, e1, ...) and bounding boxes.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "click",
    description: "Click an element by ref or coordinates; supports left/right/middle button, double/triple click, and modifiers.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Element ref ID from snapshot (e.g. e0)." },
        x: { type: "number", description: "Viewport X coordinate." },
        y: { type: "number", description: "Viewport Y coordinate." },
        button: { type: "string", enum: ["left", "right", "middle"], default: "left" },
        clickCount: { type: "number", enum: [1, 2, 3], default: 1, description: "1=single, 2=double, 3=triple click." },
        modifiers: { type: "array", items: { type: "string", enum: ["ctrl", "shift", "alt", "meta"] } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "hover",
    description: "Move the mouse cursor over an element ref or viewport coordinates (x, y) to trigger hover states.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "scroll",
    description: "Scroll the page or a target area by (deltaX, deltaY) using wheel events.",
    inputSchema: {
      type: "object",
      properties: {
        deltaX: { type: "number", default: 0 },
        deltaY: { type: "number", default: -320, description: "Negative scrolls down, positive scrolls up." },
        ref: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "drag",
    description: "Drag from a source ref/coordinates to a destination ref/coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        fromRef: { type: "string" },
        fromX: { type: "number" },
        fromY: { type: "number" },
        toRef: { type: "string" },
        toX: { type: "number" },
        toY: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "type",
    description: "Type text into a target element ref or focused element, optionally clearing existing text or pressing Enter.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        text: { type: "string" },
        clearFirst: { type: "boolean", default: false },
        submit: { type: "boolean", default: false },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "press",
    description: "Press a key or key combination (e.g. ['Enter'], ['Escape'], ['ctrl', 'a']).",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string" },
        keys: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "select",
    description: "Select an option in a <select> dropdown by value or visible label.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        value: { type: "string" },
        label: { type: "string" },
      },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "wait",
    description: "Wait for a fixed duration (ms) or until a CSS selector or text appears on the page.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        ms: { type: "number" },
        selector: { type: "string" },
        text: { type: "string" },
        timeoutMs: { type: "number", default: 10000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "screenshot",
    description: "Capture a screenshot of the current browser page for visual inspection.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: { fullPage: { type: "boolean", default: false } },
      additionalProperties: false,
    },
  },
  {
    name: "back",
    description: "Navigate back in browser history.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "forward",
    description: "Navigate forward in browser history.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "reload",
    description: "Reload the current page.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "preview",
    description: "Preview inline HTML or a relative workspace HTML file in the embedded browser.",
    inputSchema: {
      type: "object",
      properties: {
        html: { type: "string" },
        path: { type: "string" },
        name: { type: "string" },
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
        text: `Browser bridge unavailable (missing ${missing}). Action required: disable and re-enable the "browser-use" plugin in Marketplace (or restart VibeHarness) to inject a fresh bridge token. Do not retry until re-enabled.`,
      }],
    };
  }
  const endpoint = new URL("/browser/command", HOST_URL).toString();
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vibeharness-browser-token": HOST_TOKEN,
      },
      body: JSON.stringify({ op, ...args }),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      isError: true,
      content: [{
        type: "text",
        text: `Browser bridge unreachable (POST ${endpoint} failed: ${msg}). The desktop host may still be starting or restarted. Retry once, or restart VibeHarness if it persists.`,
      }],
    };
  }
  const result = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.status === 401) {
    return {
      isError: true,
      content: [{
        type: "text",
        text: `Browser bridge authentication failed (HTTP 401 on POST ${endpoint}: ${String(result.error ?? "invalid token")}). The plugin's bridge token is out of sync with the desktop host (permanent until reloaded). Action required: ask the user to disable and re-enable "browser-use" in Marketplace or restart VibeHarness.`,
      }],
    };
  }
  if (!response.ok || !result.ok) {
    return {
      isError: true,
      content: [{ type: "text", text: `Browser error (HTTP ${response.status} on ${endpoint}): ${String(result.error ?? response.statusText)}` }],
    };
  }
  if (op === "snapshot" && typeof result.snapshot === "string") {
    return { content: [{ type: "text", text: result.snapshot }] };
  }
  if (op === "screenshot" && typeof result.screenshotBase64 === "string") {
    return {
      content: [
        { type: "text", text: `Captured browser screenshot of ${String(result.url ?? "page")} (${String(result.title ?? "untitled")}).` },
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
            serverInfo: { name: "browser_use", version: "1.0.0" },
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
