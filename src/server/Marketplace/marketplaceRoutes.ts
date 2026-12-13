import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpManager } from "@vibeharness/agent";
import { readMcpConfig } from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";
import { type MarketType, MarketplaceStoreError } from "./marketplaceStore.js";

type MarketplaceStore = ReturnType<typeof import("./marketplaceStore.js").createMarketplaceStore>;
type CommunityCatalog = ReturnType<typeof import("./Community/Catalog/communityCatalog.js").createCommunityCatalog>;

export async function handleMarketplaceRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly store: MarketplaceStore;
  readonly community: CommunityCatalog;
  readonly mcpManager: McpManager;
  readonly homeDirectory: string;
  readonly skillsDirectory: string;
  readonly markerDirectory: string;
  readonly workspaceRoot: string;
}): Promise<boolean> {
  const { request, response, pathname, searchParams, store } = input;
  if (request.method === "GET" && pathname === "/api/marketplace") {
    if (searchParams.get("channel") === "community") {
      try {
        const official = await store.list();
        const community = await input.community.list({
          homeDirectory: input.homeDirectory,
          skillsDirectory: input.skillsDirectory,
          markerDirectory: input.markerDirectory,
          refresh: searchParams.get("refresh") === "1",
          officialIds: new Set(official.entries.map((entry) => `${entry.type}:${entry.id}`)),
        });
        sendJson(response, 200, community);
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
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
      const channel = searchParams.get("channel");
      const detail = channel === "community"
        ? await input.community.detail({ type, id, homeDirectory: input.homeDirectory })
        : await store.detail(type, id);
      sendJson(response, 200, detail);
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
      const result = body.channel === "community"
        ? await input.community.install({
          type,
          id: body.id,
          homeDirectory: input.homeDirectory,
          skillsDirectory: input.skillsDirectory,
          markerDirectory: input.markerDirectory,
        })
        : await store.install(type, body.id);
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
