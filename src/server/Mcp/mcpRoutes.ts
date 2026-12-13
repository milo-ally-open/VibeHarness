import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { McpManager } from "@vibeharness/agent";
import { readMcpConfig } from "@vibeharness/agent";
import { sendJson } from "../Http/module.js";

export async function handleMcpRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly manager: McpManager;
  readonly homeDirectory: string;
  readonly workspaceRoot: string;
}): Promise<boolean> {
  const { request, response, pathname, manager, homeDirectory, workspaceRoot } = input;
  if (request.method === "GET" && pathname === "/api/mcp") {
    const config = await readMcpConfig({ homeDirectory, workspaceRoot });
    const statuses = manager.statuses();
    const servers = Object.fromEntries(Object.entries(config.servers).map(([name, server]) => [
      name,
      {
        transport: server.url ? "http" : "stdio",
        enabled: server.enabled !== false,
        ...(statuses[name] ? statuses[name] : {
          status: server.enabled === false ? "disabled" : "not_loaded",
          toolCount: 0,
        }),
      },
    ]));
    sendJson(response, 200, {
      servers,
      errors: config.errors,
      configFiles: [
        join(homeDirectory, ".vibeharness", "mcp.json"),
        join(workspaceRoot, ".vibeharness", "mcp.json"),
      ],
    });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/mcp/reload") {
    const config = await readMcpConfig({ homeDirectory, workspaceRoot });
    await manager.restart(config.servers);
    sendJson(response, 200, { servers: manager.statuses(), errors: config.errors });
    return true;
  }

  return false;
}
