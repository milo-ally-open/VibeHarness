import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpManager } from "@vibeharness/agent";
import { readMcpConfig } from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";
import { type MarketType, MarketplaceStoreError } from "./marketplaceStore.js";

type MarketplaceStore = ReturnType<typeof import("./marketplaceStore.js").createMarketplaceStore>;

export async function handleMarketplaceRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly store: MarketplaceStore;
  readonly mcpManager: McpManager;
  readonly homeDirectory: string;
  readonly workspaceRoot: string;
}): Promise<boolean> {
  const { request, response, pathname, searchParams, store } = input;
  if (request.method === "GET" && pathname === "/api/marketplace") {
    sendJson(response, 200, await store.list());
    return true;
  }
  if (request.method === "GET" && pathname === "/api/marketplace/detail") {
    const type = parseType(searchParams.get("type"));
    const id = searchParams.get("id");
    if (!type || !id) {
      sendJson(response, 400, { error: "Marketplace detail requires a type and id." });
      return true;
    }
    try {
      sendJson(response, 200, await store.detail(type, id));
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }
  if (request.method === "POST" && pathname === "/api/marketplace/install") {
    const body = await readJson(request);
    const type = parseType(body.type);
    if (!type || typeof body.id !== "string") {
      sendJson(response, 400, { error: "Marketplace install requires a type and id." });
      return true;
    }
    try {
      const result = await store.install(type, body.id);
      if (type === "mcp") await reloadMcp(input);
      sendJson(response, 200, result);
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }
  if (request.method === "POST" && pathname === "/api/marketplace/uninstall") {
    const body = await readJson(request);
    const type = parseType(body.type);
    if (!type || typeof body.id !== "string") {
      sendJson(response, 400, { error: "Marketplace uninstall requires a type and id." });
      return true;
    }
    try {
      await store.uninstall(type, body.id);
      if (type === "mcp") await reloadMcp(input);
      sendJson(response, 200, { removed: true });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }
  return false;
}

async function reloadMcp(input: {
  readonly mcpManager: McpManager;
  readonly homeDirectory: string;
  readonly workspaceRoot: string;
}): Promise<void> {
  const config = await readMcpConfig({
    homeDirectory: input.homeDirectory,
    workspaceRoot: input.workspaceRoot,
  });
  await input.mcpManager.restart(config.servers);
}

function parseType(value: unknown): MarketType | undefined {
  return value === "plugin" || value === "skill" || value === "mcp" ? value : undefined;
}

function sendError(response: ServerResponse, error: unknown): void {
  sendJson(response, error instanceof MarketplaceStoreError ? error.statusCode : 400, {
    error: error instanceof Error ? error.message : String(error),
  });
}
