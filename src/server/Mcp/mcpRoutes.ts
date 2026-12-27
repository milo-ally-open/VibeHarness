import type { IncomingMessage, ServerResponse } from "node:http";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpManager, McpServerConfig, McpServerUpdate } from "@vibeharness/agent";
import {
  mcpEnvironmentNames,
  readMcpConfig,
  readMcpConfigFile,
  removeMcpServerConfig,
  saveMcpServerConfig,
} from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";
import { readManualMcpMarker, removeManualMcpMarker, writeManualMcpMarker } from "../Marketplace/Mine/manualMcp.js";

type McpConfigScope = "user" | "workspace";

export async function handleMcpRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly manager: McpManager;
  readonly homeDirectory: string;
  readonly workspaceRoot: string;
  readonly workspaceRoots?: () => readonly string[];
  readonly markerDirectory: string;
  readonly pluginRoots?: () => readonly string[];
}): Promise<boolean> {
  const { request, response, pathname, manager, homeDirectory, workspaceRoot, markerDirectory, pluginRoots } = input;
  if (request.method === "GET" && pathname === "/api/mcp") {
    const config = await readMcpConfig({
      homeDirectory,
      workspaceRoot,
      ...(input.workspaceRoots ? { workspaceRoots: input.workspaceRoots() } : {}),
      ...(pluginRoots ? { pluginRoots: pluginRoots() } : {}),
    });
    const [userServers, workspaceServers] = await Promise.all([
      readMcpConfigFile(homeDirectory).catch(() => ({})),
      readMcpConfigFile(workspaceRoot).catch(() => ({})),
    ]);
    const statuses = manager.statuses();
    const activeScope = new Map<string, McpConfigScope>();
    for (const name of Object.keys(workspaceServers)) activeScope.set(name, "workspace");
    for (const name of Object.keys(userServers)) activeScope.set(name, "user");
    const servers = Object.fromEntries(Object.entries(config.servers).map(([name, server]) => [
      name,
      {
        transport: server.url ? "http" : "stdio",
        enabled: server.enabled !== false,
        scope: activeScope.get(name) ?? "user",
        ...(statuses[name] ? statuses[name] : {
          status: server.enabled === false ? "disabled" : "not_loaded",
          toolCount: 0,
        }),
      },
    ]));
    const configuredServers = [
      ...toConfiguredServers(userServers, "user", activeScope),
      ...toConfiguredServers(workspaceServers, "workspace", activeScope),
    ];
    const managedNames = new Set(configuredServers.map((server) => server.name));
    const externalServers = Object.entries(config.servers)
      .filter(([name]) => !managedNames.has(name))
      .map(([name, server]) => ({
        name, transport: server.url ? "http" : "stdio",
        enabled: server.enabled !== false,
      }));
    sendJson(response, 200, {
      servers,
      configuredServers,
      externalServers,
      errors: config.errors,
      configFiles: [
        join(homeDirectory, ".vibeharness", "mcp.json"),
        join(workspaceRoot, ".vibeharness", "mcp.json"),
      ],
    });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/mcp/servers") {
    const body = await readJson(request);
    const scope = parseScope(body.scope);
    if (typeof body.name !== "string" || !isRecord(body.server)) {
      throw new TypeError("MCP server name and server configuration are required.");
    }
    const root = scope === "user" ? homeDirectory : workspaceRoot;
    const [targetConfig, userConfig, workspaceConfig, marker] = await Promise.all([
      readMcpConfigFile(root),
      readMcpConfigFile(homeDirectory),
      readMcpConfigFile(workspaceRoot),
      readManualMcpMarker(markerDirectory, body.name),
    ]);
    const hasMarketplaceOwner = await readMarketplaceMcpMarker(markerDirectory, body.name);
    const shouldOwn = !targetConfig[body.name]
      && !userConfig[body.name]
      && !workspaceConfig[body.name]
      && !marker
      && !hasMarketplaceOwner;
    await saveMcpServerConfig(root, body.name, body.server as McpServerUpdate);
    if (shouldOwn) await writeManualMcpMarker({ markerDirectory, id: body.name, scope });
    await restartConfiguredServers(manager, homeDirectory, workspaceRoot, pluginRoots, input.workspaceRoots);
    sendJson(response, 200, { saved: true });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/mcp/servers/manual") {
    const body = await readJson(request);
    const scope = parseScope(body.scope);
    if (typeof body.name !== "string" || !isRecord(body.server)) {
      throw new TypeError("MCP server name and server configuration are required.");
    }
    const [userConfig, workspaceConfig, marker] = await Promise.all([
      readMcpConfigFile(homeDirectory),
      readMcpConfigFile(workspaceRoot),
      readManualMcpMarker(markerDirectory, body.name),
    ]);
    if (userConfig[body.name] || workspaceConfig[body.name] || marker
      || await readMarketplaceMcpMarker(markerDirectory, body.name)) {
      sendJson(response, 409, { error: `MCP server '${body.name}' already exists and was not created here.` });
      return true;
    }

    const root = scope === "user" ? homeDirectory : workspaceRoot;
    await saveMcpServerConfig(root, body.name, body.server as McpServerUpdate);
    try {
      await writeManualMcpMarker({ markerDirectory, id: body.name, scope });
    } catch (error) {
      await removeMcpServerConfig(root, body.name).catch(() => undefined);
      throw error;
    }
    await restartConfiguredServers(manager, homeDirectory, workspaceRoot, pluginRoots, input.workspaceRoots);
    sendJson(response, 201, { saved: true });
    return true;
  }

  const enabledMatch = /^\/api\/mcp\/servers\/([^/]+)\/enabled$/.exec(pathname);
  if (request.method === "PATCH" && enabledMatch) {
    const body = await readJson(request);
    const scope = parseScope(body.scope);
    if (typeof body.enabled !== "boolean") {
      throw new TypeError("MCP server enabled must be a boolean.");
    }
    const name = decodeURIComponent(enabledMatch[1]!);
    const root = scope === "user" ? homeDirectory : workspaceRoot;
    const servers = await readMcpConfigFile(root);
    const current = servers[name];
    if (!current) {
      sendJson(response, 404, { error: `MCP server '${name}' was not found in ${scope} configuration.` });
      return true;
    }
    await saveMcpServerConfig(root, name, {
      transport: current.url ? "http" : "stdio",
      enabled: body.enabled,
    });
    await restartConfiguredServers(manager, homeDirectory, workspaceRoot, pluginRoots, input.workspaceRoots);
    sendJson(response, 200, { name, enabled: body.enabled });
    return true;
  }

  const serverMatch = /^\/api\/mcp\/servers\/([^/]+)$/.exec(pathname);
  if (request.method === "DELETE" && serverMatch) {
    const url = new URL(request.url ?? "/", "http://localhost");
    const scope = parseScope(url.searchParams.get("scope"));
    const name = decodeURIComponent(serverMatch[1]!);
    const root = scope === "user" ? homeDirectory : workspaceRoot;
    const result = await removeMcpServerConfig(root, name);
    const markerRemoved = await removeManualMcpMarker({ markerDirectory, id: name, scope });
    if (!result.removed && !markerRemoved) {
      sendJson(response, 404, { error: `MCP server '${name}' was not found in ${scope} configuration.` });
      return true;
    }
    await restartConfiguredServers(manager, homeDirectory, workspaceRoot, pluginRoots, input.workspaceRoots);
    sendJson(response, 200, { removed: true });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/mcp/reload") {
    const config = await readMcpConfig({
      homeDirectory,
      workspaceRoot,
      ...(input.workspaceRoots ? { workspaceRoots: input.workspaceRoots() } : {}),
      ...(pluginRoots ? { pluginRoots: pluginRoots() } : {}),
    });
    await manager.restart(config.servers);
    sendJson(response, 200, { servers: manager.statuses(), errors: config.errors });
    return true;
  }

  const authorizationMatch = /^\/api\/mcp\/servers\/([^/]+)\/(authorize|revoke)$/.exec(pathname);
  if (request.method === "POST" && authorizationMatch) {
    const name = decodeURIComponent(authorizationMatch[1]!);
    if (authorizationMatch[2] === "authorize") {
      const body = await readJson(request);
      await manager.authorize(name, { force: body.force === true });
    } else {
      await manager.revoke(name);
    }
    sendJson(response, 200, { name, status: manager.statuses()[name] });
    return true;
  }

  return false;
}

async function readMarketplaceMcpMarker(directory: string, id: string): Promise<boolean> {
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(id) || id.includes("..")) return false;
  const markerPath = join(directory, `mcp-${id}.json`);
  const info = await lstat(markerPath).catch(() => undefined);
  if (!info?.isFile() || info.isSymbolicLink()) return false;
  const value = await readFile(markerPath, "utf8")
    .then((content) => JSON.parse(content) as unknown)
    .catch(() => undefined);
  return isRecord(value) && value.id === id && value.type === "mcp";
}

function toConfiguredServers(
  servers: Record<string, McpServerConfig>,
  scope: McpConfigScope,
  activeScope: ReadonlyMap<string, McpConfigScope>,
) {
  return Object.entries(servers).map(([name, server]) => ({
    name,
    scope,
    transport: server.url ? "http" as const : "stdio" as const,
    enabled: server.enabled !== false,
    active: activeScope.get(name) === scope,
    ...(server.command === undefined ? {} : { command: server.command }),
    ...(server.url === undefined ? {} : { endpoint: safeEndpoint(server.url) }),
    ...(server.timeoutMs === undefined ? {} : { timeoutMs: server.timeoutMs }),
    envNames: mcpEnvironmentNames(server),
    envKeys: Object.keys(server.env ?? {}),
    headerKeys: Object.keys(server.headers ?? {}),
  }));
}

function safeEndpoint(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return "Configured endpoint";
  }
}

function parseScope(value: unknown): McpConfigScope {
  if (value === "user" || value === "workspace") return value;
  throw new TypeError("MCP configuration scope must be 'user' or 'workspace'.");
}

async function restartConfiguredServers(
  manager: McpManager,
  homeDirectory: string,
  workspaceRoot: string,
  pluginRoots?: () => readonly string[],
  workspaceRoots?: () => readonly string[],
): Promise<void> {
  const config = await readMcpConfig({
    homeDirectory,
    workspaceRoot,
    ...(workspaceRoots ? { workspaceRoots: workspaceRoots() } : {}),
    ...(pluginRoots ? { pluginRoots: pluginRoots() } : {}),
  });
  if (config.errors.length > 0) {
    throw new Error(`MCP configuration is invalid: ${config.errors.join("; ")}`);
  }
  await manager.restart(config.servers);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
