import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolCatalog, ToolRegistrationOwner } from "@vibeharness/sdk";
import {
  expandMcpEnvironment,
  missingMcpEnvironment,
  mcpEnvironmentNames,
  type McpServerConfig,
  type McpServerMap,
} from "./mcpConfig.js";
import type {
  McpClient,
  McpClientFactory,
  McpServerStatus,
} from "./mcpTypes.js";
import { createMcpTool } from "../tools/MCPTool/mcpTool.js";
import { McpOAuthProvider } from "./OAuth/oauthProvider.js";
import { childProcessEnvironment } from "../platform/childEnvironment.js";

const LIST_TOOLS_TIMEOUT_MS = 10_000;
const DEFAULT_CALL_TIMEOUT_MS = 60_000;
const MAX_RECONNECTS = 3;
const RECONNECT_DELAYS_MS = [1_000, 4_000, 16_000];

export class McpAuthRequiredError extends Error {
  constructor(readonly serverName: string) {
    super(`MCP server '${serverName}' requires authorization.`);
    this.name = "McpAuthRequiredError";
  }
}

export const createMcpClient: McpClientFactory = async (
  config,
  serverName,
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  environment = process.env,
) => {
  if (config.url) {
    const headers = Object.fromEntries(
      Object.entries(config.headers ?? {}).map(([key, value]) => [
        key,
        expandMcpEnvironment(value, environment),
      ]),
    );
    const client = new Client({ name: "VibeHarness", version: "0.1.0" });
    const url = expandMcpEnvironment(config.url, environment);
    const oauth = new McpOAuthProvider({
      serverName,
      serverUrl: url,
      homeDirectory,
      ...(config.auth?.scopes ? { scopes: config.auth.scopes } : {}),
      ...(config.auth?.clientId !== undefined ? { clientId: config.auth.clientId } : {}),
      ...(config.auth?.clientMetadataUrl !== undefined
        ? { clientMetadataUrl: config.auth.clientMetadataUrl }
        : {}),
    });
    const tokens = await oauth.tokens().catch(() => undefined);
    const hasAuthorizationHeader = Object.keys(headers)
      .some((key) => key.toLowerCase() === "authorization");
    if (!hasAuthorizationHeader && tokens?.access_token) {
      headers.Authorization = `Bearer ${tokens.access_token}`;
    }
    const transport = new StreamableHTTPClientTransport(
      new URL(url),
      { requestInit: { headers } },
    );
    try {
      await client.connect(transport);
    } catch (error) {
      if (!hasAuthorizationHeader && isUnauthorizedError(error)) {
        throw new McpAuthRequiredError(serverName);
      }
      throw error;
    }
    return adaptSdkMcpClient(client);
  }
  if (config.command) {
    const configuredEnvironment: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(config.env ?? {})) {
      configuredEnvironment[key] = expandMcpEnvironment(value, environment);
    }
    const env = childProcessEnvironment(process.env, configuredEnvironment) as Record<string, string>;
    const client = new Client({ name: "VibeHarness", version: "0.1.0" });
    const transport = new StdioClientTransport({
      command: expandMcpEnvironment(config.command, environment),
      args: (config.args ?? []).map((value) => expandMcpEnvironment(value, environment)),
      env,
    });
    await client.connect(transport);
    return adaptSdkMcpClient(client);
  }
  throw new Error("MCP server requires a command or url transport.");
};

export function adaptSdkMcpClient(client: Client): McpClient {
  const adapted: McpClient = {
    listTools: () => client.listTools() as ReturnType<McpClient["listTools"]>,
    callTool: (input, options) =>
      // SDK Client.callTool expects (params, resultSchema?, requestOptions?).
      client.callTool(input, undefined, options) as ReturnType<McpClient["callTool"]>,
    close: () => client.close(),
  };
  Object.defineProperty(adapted, "onclose", {
    get: () => client.onclose,
    set: (handler) => {
      client.onclose = handler;
    },
    enumerable: true,
    configurable: true,
  });
  return adapted;
}
type ServerEntry = {
  readonly config: McpServerConfig;
  readonly client: McpClient;
  readonly registrations: Array<{ dispose(): void }>;
  readonly status: McpServerStatus;
  readonly environmentFingerprint: string;
};

export class McpManager {
  readonly #entries = new Map<string, ServerEntry>();
  readonly #catalog: ToolCatalog;
  readonly #factory: McpClientFactory;
  readonly #homeDirectory: string;
  readonly #environment: Readonly<Record<string, string | undefined>>;
  readonly #authorizations = new Map<string, Promise<void>>();
  #disposed = false;
  #lifecycle: Promise<void> = Promise.resolve();

  constructor(
    catalog: ToolCatalog,
    factory?: McpClientFactory,
    homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
    environment: Readonly<Record<string, string | undefined>> = {},
  ) {
    this.#catalog = catalog;
    this.#homeDirectory = homeDirectory;
    this.#environment = environment;
    this.#factory = factory ?? ((config, name, _homeDirectory, env) =>
      createMcpClient(config, name, homeDirectory, env));
  }

  statuses(): Readonly<Record<string, McpServerStatus>> {
    return Object.fromEntries([...this.#entries].map(([name, entry]) => [name, entry.status]));
  }

  async start(servers: McpServerMap): Promise<void> {
    await this.#serialize(async () => {
      this.#disposed = false;
      await Promise.all(Object.entries(servers).map(async ([name, config]) => {
        if (config.enabled === false || this.#entries.has(name)) return;
        await this.#connect(name, config);
      }));
    });
  }

  async restart(servers: McpServerMap): Promise<void> {
    await this.#serialize(async () => {
      this.#disposed = false;
      for (const [name, current] of this.#entries) {
        const next = servers[name];
        if (!next || next.enabled === false
          || stableJson(current.config) !== stableJson(next)
          || current.environmentFingerprint !== environmentFingerprint(next, this.#environment)
          || (current.status.status !== "ready" && current.status.status !== "connecting")) {
          await this.#teardown(name);
        }
      }
      await Promise.all(Object.entries(servers).map(async ([name, config]) => {
        if (config.enabled === false || this.#entries.has(name)) return;
        await this.#connect(name, config);
      }));
    });
  }

  async dispose(): Promise<void> {
    await this.#serialize(async () => {
      this.#disposed = true;
      for (const name of [...this.#entries.keys()]) await this.#teardown(name);
    });
  }

  authorize(name: string, options: { readonly force?: boolean } = {}): Promise<void> {
    const active = this.#authorizations.get(name);
    if (active) return active;
    const pending = this.#authorize(name, options);
    this.#authorizations.set(name, pending);
    void pending.finally(() => {
      if (this.#authorizations.get(name) === pending) this.#authorizations.delete(name);
    }).catch(() => undefined);
    return pending;
  }

  async #authorize(name: string, options: { readonly force?: boolean }): Promise<void> {
    const entry = this.#entries.get(name);
    if (!entry) throw new Error(`Unknown MCP server '${name}'.`);
    if (!entry.config.url) throw new Error(`MCP server '${name}' does not use HTTP transport.`);
    const provider = this.#oauthProvider(name, entry.config);
    await provider.prepare();
    try {
      if (options.force) await provider.clearTokens();
      await provider.ensureAuthorized();
    } finally {
      await provider.close();
    }
    await this.#serialize(async () => {
      const current = this.#entries.get(name);
      if (!current) return;
      await this.#teardown(name);
      await this.#connect(name, current.config);
    });
  }

  async revoke(name: string): Promise<void> {
    if (this.#authorizations.has(name)) {
      throw new Error(`MCP server '${name}' authorization is still in progress.`);
    }
    const entry = this.#entries.get(name);
    if (!entry) throw new Error(`Unknown MCP server '${name}'.`);
    if (!entry.config.url) throw new Error(`MCP server '${name}' does not use HTTP transport.`);
    await this.#oauthProvider(name, entry.config).clearTokens();
    await this.#serialize(async () => {
      const current = this.#entries.get(name);
      if (!current) return;
      await this.#teardown(name);
      this.#entries.set(name, {
        ...current,
        client: unavailableClient,
        registrations: [],
        status: { status: "needs_auth", toolCount: 0, oauthAuthorized: false },
      });
    });
  }

  async #serialize(task: () => Promise<void>): Promise<void> {
    const pending = this.#lifecycle.then(task, task);
    this.#lifecycle = pending.catch(() => undefined);
    await pending;
  }

  async #connect(name: string, config: McpServerConfig): Promise<void> {
    const fingerprint = environmentFingerprint(config, this.#environment);
    const missing = missingMcpEnvironment(config, this.#environment);
    if (missing.length) {
      this.#entries.set(name, {
        config,
        client: unavailableClient,
        registrations: [],
        status: { status: "unconfigured", toolCount: 0, missingEnv: missing },
        environmentFingerprint: fingerprint,
      });
      return;
    }
    let client: McpClient | undefined;
    let oauthAuthorized = false;
    const registrations: Array<{ dispose(): void }> = [];
    try {
      const hasAuthorizationHeader = Object.keys(config.headers ?? {})
        .some((key) => key.toLowerCase() === "authorization");
      oauthAuthorized = Boolean(config.url && !hasAuthorizationHeader
        && await this.#oauthProvider(name, config).tokens());
      client = await this.#factory(config, name, this.#homeDirectory, this.#environment);
      if (this.#disposed) {
        await safeClose(client);
        return;
      }
      const { tools } = await withTimeout(
        client.listTools(),
        LIST_TOOLS_TIMEOUT_MS,
        `MCP server '${name}' did not list tools in time.`,
      );
      if (this.#disposed) {
        await safeClose(client);
        return;
      }
      const connectedClient = client;
      const registeredNames = new Set(
        this.#catalog.list("task").map((tool) => tool.definition.name),
      );
      for (const remoteTool of tools) {
        const definition = createMcpTool({
          serverName: name,
          tool: remoteTool,
          timeoutMs: config.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
          call: async (serverName, toolName, args, options) => {
            const connected = this.#entries.get(serverName)?.client;
            if (!connected) throw new Error(`MCP server '${serverName}' is disconnected.`);
            return connected.callTool({ name: toolName, arguments: args }, options);
          },
        });
        if (registeredNames.has(definition.definition.name)) {
          throw new Error(
            `MCP tool '${definition.definition.name}' conflicts with a registered tool.`,
          );
        }
        const owner: ToolRegistrationOwner = {
          pluginName: `@vibeharness/agent.mcp.${name}`,
          instanceId: randomUUID(),
          isActive: () => !this.#disposed && this.#entries.has(name),
        };
        registrations.push(this.#catalog.register(definition, owner));
        registeredNames.add(definition.definition.name);
      }
      const entry: ServerEntry = {
        config,
        client: connectedClient,
        registrations,
        environmentFingerprint: fingerprint,
        status: {
          status: "ready",
          toolCount: registrations.length,
          ...(oauthAuthorized ? { oauthAuthorized: true } : {}),
        },
      };
      this.#entries.set(name, entry);
      connectedClient.onclose = () => {
        void this.#handleClose(name, connectedClient);
      };
    } catch (error) {
      for (const registration of registrations) registration.dispose();
      this.#entries.set(name, {
        config,
        client: unavailableClient,
        registrations: [],
        environmentFingerprint: fingerprint,
        status: error instanceof McpAuthRequiredError
          ? {
            status: "needs_auth",
            toolCount: 0,
            error: errorMessage(error),
            ...(oauthAuthorized ? { oauthAuthorized: true } : {}),
          }
          : { status: "failed", toolCount: 0, error: errorMessage(error) },
      });
      if (client) await safeClose(client);
    }
  }

  #oauthProvider(name: string, config: McpServerConfig): McpOAuthProvider {
    const url = new URL(expandMcpEnvironment(config.url ?? "", this.#environment)).toString();
    return new McpOAuthProvider({
      serverName: name,
      serverUrl: url,
      homeDirectory: this.#homeDirectory,
      probeCimd: true,
      ...(config.auth?.scopes ? { scopes: config.auth.scopes } : {}),
      ...(config.auth?.clientId !== undefined ? { clientId: config.auth.clientId } : {}),
      ...(config.auth?.clientMetadataUrl !== undefined
        ? { clientMetadataUrl: config.auth.clientMetadataUrl }
        : {}),
    });
  }

  async #handleClose(name: string, client: McpClient): Promise<void> {
    const current = this.#entries.get(name);
    if (!current || current.client !== client || this.#disposed) return;
    await this.#teardown(name);
    const next = { ...current, status: { status: "connecting", toolCount: 0 } as McpServerStatus };
    this.#entries.set(name, next);
    let attempt = 0;
    while (attempt < MAX_RECONNECTS && !this.#disposed) {
      await delay(RECONNECT_DELAYS_MS[attempt]!);
      if (this.#disposed || this.#entries.get(name) !== next) return;
      await this.#connect(name, current.config);
      const connected = this.#entries.get(name);
      if (connected?.status.status === "ready") return;
      if (this.#disposed) return;
      // A failed attempt replaces its entry with a diagnostic status. Restore the
      // generation marker so later attempts can proceed without racing a restart.
      if (this.#entries.get(name) === connected) this.#entries.set(name, next);
      attempt += 1;
    }
    const latest = this.#entries.get(name);
    if (latest) {
      this.#entries.set(name, {
        ...latest,
        status: { status: "failed", toolCount: 0, error: "MCP reconnect attempts exhausted." },
      });
    }
  }

  async #teardown(name: string): Promise<void> {
    const entry = this.#entries.get(name);
    if (!entry) return;
    this.#entries.delete(name);
    for (const registration of entry.registrations) registration.dispose();
    entry.client.onclose = undefined;
    if (entry.client !== unavailableClient) await safeClose(entry.client);
  }
}

const unavailableClient: McpClient = {
  async listTools() { return { tools: [] }; },
  async callTool() { throw new Error("MCP server is not connected."); },
  async close() {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${stableJson(value[key])}`,
    ).join(",")}}`;
  }
  return JSON.stringify(value);
}

function environmentFingerprint(
  config: McpServerConfig,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const resolved = mcpEnvironmentNames(config).sort().map((name) => [
    name,
    environment[name] ?? process.env[name] ?? null,
  ]);
  return createHash("sha256").update(JSON.stringify(resolved)).digest("hex");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isUnauthorizedError(error: unknown): boolean {
  if (!error) return false;
  const name = (error as { constructor?: { name?: string } }).constructor?.name;
  if (name === "UnauthorizedError") return true;
  const code = (error as { code?: unknown }).code;
  if (code === 401) return true;
  return /\b401\b|unauthorized/i.test(errorMessage(error));
}

async function safeClose(client: McpClient): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.close().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
