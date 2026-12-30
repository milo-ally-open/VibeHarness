import * as readline from "node:readline";

type JsonRpcRequest = {
  readonly jsonrpc?: unknown;
  readonly id?: string | number | null;
  readonly method?: unknown;
  readonly params?: unknown;
};

const tools = [{
  name: "greet",
  description: "Create a short greeting for a named person.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string", minLength: 1, description: "Person to greet." } },
    required: ["name"],
    additionalProperties: false,
  },
}];

function respond(id: string | number | null, result: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function fail(id: string | number | null, code: number, message: string): void {
  process.stdout.write(`${JSON.stringify({
    jsonrpc: "2.0",
    id,
    error: { code, message },
  })}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  let request: JsonRpcRequest;
  try {
    request = JSON.parse(line) as JsonRpcRequest;
  } catch {
    return;
  }
  if (request.id === undefined) return;
  if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    fail(request.id, -32600, "Invalid JSON-RPC request.");
    return;
  }

  switch (request.method) {
    case "initialize":
      respond(request.id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "hello_world", version: "0.1.0" },
      });
      break;
    case "ping":
      respond(request.id, {});
      break;
    case "tools/list":
      respond(request.id, { tools });
      break;
    case "tools/call": {
      const params = isRecord(request.params) ? request.params : {};
      const args = isRecord(params.arguments) ? params.arguments : {};
      const name = typeof args.name === "string" ? args.name.trim() : "";
      if (params.name !== "greet" || !name) {
        respond(request.id, {
          isError: true,
          content: [{ type: "text", text: "Call greet with a non-empty name." }],
        });
        break;
      }
      respond(request.id, {
        content: [{ type: "text", text: `Hello, ${name}!` }],
      });
      break;
    }
    default:
      fail(request.id, -32601, `Method not found: ${request.method}`);
  }
});
