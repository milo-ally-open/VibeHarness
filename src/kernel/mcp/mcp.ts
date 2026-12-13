import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolCatalog, ToolRegistrationOwner } from "@vibeharness/sdk";
import {
  expandMcpEnvironment,
  missingMcpEnvironment,
  type McpServerConfig,
  type McpServerMap,
} from "./mcpConfig.js";
import type {
  McpClient,
  McpClientFactory,
  McpServerStatus,
} from "./mcpTypes.js";
import { createMcpTool } from "../tools/MCPTool/mcpTool.js";

const LIST_TOOLS_TIMEOUT_MS = 10_000;
const DEFAULT_CALL_TIMEOUT_MS = 60_000;
const MAX_RECONNECTS = 3;
const RECONNECT_DELAYS_MS = [1_000, 4_000, 16_000];

export const createMcpClient: McpClientFactory = async (config) => {
  if (config.url) {
    const headers = Object.fromEntries(
      Object.entries(config.headers ?? {}).map(([key, value]) => [
        key,
        expandMcpEnvironment(value),
      ]),
    );
    const client = new Client({ name: "VibeHarness", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(expandMcpEnvironment(config.url)),
      { requestInit: { headers } },
    );
    await client.connect(transport);
    return client as unknown as McpClient;
  }
  if (config.command) {
    const env: Record<string, string> = { ...process.env } as Record<string, string>;
    for (const [key, value] of Object.entries(config.env ?? {})) {
      env[key] = expandMcpEnvironment(value);
    }
    const client = new Client({ name: "VibeHarness", version: "0.1.0" });
    const transport = new StdioClientTransport({
      command: expandMcpEnvironment(config.command),
      args: (config.args ?? []).map(expandMcpEnvironment),
      env,
    });
    await client.connect(transport);
    return client as unknown as McpClient;
  }
  throw new Error("MCP server requires a command or url transport.");
};
type ServerEntry = {
  readonly config: McpServerConfig;
  readonly client: McpClient;
  readonly registrations: Array<{ dispose(): void }>;
  readonly status: McpServerStatus;
};

export class McpManager {
  readonly #entries = new Map<string, ServerEntry>();
  readonly #catalog: ToolCatalog;
  readonly #factory: McpClientFactory;
  #disposed = false;
  #lifecycle: Promise<void> = Promise.resolve();

  constructor(catalog: ToolCatalog, factory: McpClientFactory = createMcpClient) {
    this.#catalog = catalog;
    this.#factory = factory;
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
        if (!next || next.enabled === false || stableJson(current.config) !== stableJson(next)) {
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

  async #serialize(task: () => Promise<void>): Promise<void> {
    const pending = this.#lifecycle.then(task, task);
    this.#lifecycle = pending.catch(() => undefined);
    await pending;
  }

  async #connect(name: string, config: McpServerConfig): Promise<void> {
    const missing = missingMcpEnvironment(config);
    if (missing.length) {
      this.#entries.set(name, {
        config,
        client: unavailableClient,
        registrations: [],
        status: { status: "unconfigured", toolCount: 0, missingEnv: missing },
      });
      return;
    }
    let client: McpClient | undefined;
    const registrations: Array<{ dispose(): void }> = [];
    try {
      client = await this.#factory(config, name);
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
        status: { status: "ready", toolCount: registrations.length },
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
        status: { status: "failed", toolCount: 0, error: errorMessage(error) },
      });
      if (client) await safeClose(client);
    }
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
