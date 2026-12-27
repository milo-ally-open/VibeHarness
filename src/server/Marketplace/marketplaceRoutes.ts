import type { IncomingMessage, ServerResponse } from "node:http";
import type { ExtensionHost, McpManager } from "@vibeharness/agent";
import { readMcpConfig } from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";
import { type MarketType, MarketplaceStoreError } from "./marketplaceStore.js";
import { listManagedMarketplaceEntries, readManagedSkillDetail } from "./Mine/managedEntries.js";
import { importManualSkill, ManualSkillImportError } from "./Mine/manualSkill.js";

type MarketplaceStore = ReturnType<typeof import("./marketplaceStore.js").createMarketplaceStore>;
type CommunityCatalog = ReturnType<typeof import("./Community/Catalog/communityCatalog.js").createCommunityCatalog>;
type ThirdPartyCatalog = ReturnType<typeof import("./ThirdParty/Catalog/thirdPartyCatalog.js").createThirdPartyCatalog>;

export async function handleMarketplaceRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly store: MarketplaceStore;
  readonly community: CommunityCatalog;
  readonly thirdParty: ThirdPartyCatalog;
  readonly mcpManager: McpManager;
  readonly extensions?: ExtensionHost;
  readonly onPluginsChanged?: () => Promise<void>;
  readonly onSkillsChanged?: () => void;
  readonly homeDirectory: string;
  readonly skillsDirectory: string;
  readonly markerDirectory: string;
  readonly workspaceRoot: string;
}): Promise<boolean> {
  const { request, response, pathname, searchParams, store } = input;
  if (request.method === "GET" && pathname === "/api/marketplace/thirdparty") {
    try {
      const cursors = parseCursors(searchParams.get("cursors"));
      const source = parseThirdPartySource(searchParams.get("source"));
      const result = await input.thirdParty.list({
        homeDirectory: input.homeDirectory,
        skillsDirectory: input.skillsDirectory,
        markerDirectory: input.markerDirectory,
      }, {
        ...(searchParams.get("query") ? { query: searchParams.get("query")! } : {}),
        ...(source ? { source } : {}),
        ...(searchParams.get("refresh") === "1" ? { refresh: true } : {}),
        ...(cursors ? { cursors } : {}),
      });
      sendJson(response, 200, {
        items: result.entries,
        sources: result.sources,
        icons: result.icons,
        nextCursors: result.nextCursors,
      });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }
  if (request.method === "GET" && pathname === "/api/marketplace/thirdparty/detail") {
    const id = searchParams.get("id")?.trim();
    if (!id) {
      sendJson(response, 400, { error: "Third-party marketplace detail requires an id." });
      return true;
    }
    try {
      sendJson(response, 200, await input.thirdParty.detail({
        id,
        markerDirectory: input.markerDirectory,
        skillsDirectory: input.skillsDirectory,
      }));
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }
  if (request.method === "POST" && pathname === "/api/marketplace/thirdparty/install") {
    const body = await readJson(request);
    if (typeof body.id !== "string" || !body.id.trim()) {
      sendJson(response, 400, { error: "Third-party marketplace install requires an id." });
      return true;
    }
    try {
      const installed = await input.thirdParty.install({
        id: body.id.trim(),
        skillsDirectory: input.skillsDirectory,
        markerDirectory: input.markerDirectory,
      });
      input.onSkillsChanged?.();
      sendJson(response, 200, installed);
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }
  if (request.method === "GET" && pathname === "/api/marketplace") {
    if (searchParams.get("channel") === "mine") {
      const entries = await listManagedMarketplaceEntries({
        markerDirectory: input.markerDirectory,
        skillsDirectory: input.skillsDirectory,
        homeDirectory: input.homeDirectory,
        workspaceRoot: input.workspaceRoot,
        mcpStatuses: input.mcpManager.statuses(),
      });
      sendJson(response, 200, { entries, icons: {} });
      return true;
    }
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
  if (request.method === "POST" && pathname === "/api/marketplace/skills/import") {
    const body = await readJson(request);
    if (typeof body.sourcePath !== "string" || body.sourcePath.length === 0 || body.sourcePath.length > 4_096) {
      sendJson(response, 400, { error: "sourcePath must be a local path shorter than 4096 characters." });
      return true;
    }
    try {
      const skill = await importManualSkill({
        sourcePath: body.sourcePath,
        skillsDirectory: input.skillsDirectory,
        markerDirectory: input.markerDirectory,
      });
      input.onSkillsChanged?.();
      sendJson(response, 201, { skill });
    } catch (error) {
      sendJson(response, error instanceof ManualSkillImportError ? error.statusCode : 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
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
      const detail = channel === "mine" && type === "skill"
        ? { detail: await readManagedSkillDetail({
          markerDirectory: input.markerDirectory,
          skillsDirectory: input.skillsDirectory,
          id,
        }) }
        : channel === "community"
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
      if (type === "skill") input.onSkillsChanged?.();
      if (type === "plugin" && input.extensions) {
        await input.extensions.discover();
        const extension = await input.extensions.setEnabled(body.id, true);
        await input.onPluginsChanged?.();
        sendJson(response, extension.state === "failed" ? 422 : 200, { ...result, extension });
        return true;
      }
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
      if (type === "plugin" && input.extensions?.list().extensions.some((item) => item.id === body.id)) {
        await input.extensions.setEnabled(body.id, false);
      }
      await store.uninstall(type, body.id);
      if (type === "mcp") await reloadMcp(input);
      if (type === "skill") input.onSkillsChanged?.();
      if (type === "plugin" && input.extensions) {
        await input.extensions.discover();
        await input.onPluginsChanged?.();
      }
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
  readonly extensions?: ExtensionHost;
  readonly homeDirectory: string;
  readonly workspaceRoot: string;
}): Promise<void> {
  const config = await readMcpConfig({
    homeDirectory: input.homeDirectory,
    workspaceRoot: input.workspaceRoot,
    ...(input.extensions ? { pluginRoots: input.extensions.activePluginPaths() } : {}),
  });
  await input.mcpManager.restart(config.servers);
}

function parseType(value: unknown): MarketType | undefined {
  return value === "plugin" || value === "skill" || value === "mcp" ? value : undefined;
}

function parseThirdPartySource(value: string | null): "clawhub" | "skillhub" | "all" | undefined {
  if (value === "clawhub" || value === "skillhub" || value === "all") return value;
  return undefined;
}

function parseCursors(value: string | null): Partial<Record<"clawhub" | "skillhub", string>> | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new TypeError("cursors must be an object");
    }
    const record = parsed as Record<string, unknown>;
    return {
      ...(typeof record.clawhub === "string" ? { clawhub: record.clawhub } : {}),
      ...(typeof record.skillhub === "string" ? { skillhub: record.skillhub } : {}),
    };
  } catch {
    throw new MarketplaceStoreError("Third-party cursors must be a JSON object.", 400);
  }
}

function sendError(response: ServerResponse, error: unknown): void {
  sendJson(response, error instanceof MarketplaceStoreError ? error.statusCode : 400, {
    error: error instanceof Error ? error.message : String(error),
  });
}
