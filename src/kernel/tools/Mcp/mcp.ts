import { createHash, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  Tool,
  ToolCatalog,
  ToolDefinition,
  ToolExecutionContext,
  ToolProgramCandidate,
  ToolRegistrationOwner,
} from "@vibeharness/sdk";
import { z } from "zod";
import {
  expandMcpEnvironment,
  missingMcpEnvironment,
  type McpServerConfig,
  type McpServerMap,
} from "./mcpConfig.js";

const LIST_TOOLS_TIMEOUT_MS = 10_000;
const DEFAULT_CALL_TIMEOUT_MS = 60_000;
const MAX_RECONNECTS = 3;
const RECONNECT_DELAYS_MS = [1_000, 4_000, 16_000];
const MIN_TOOL_TIMEOUT_MS = 1_000;
const MAX_TOOL_TIMEOUT_MS = 300_000;
const MAX_DESCRIPTION_LENGTH = 240;
const MAX_PROPERTY_DESCRIPTION_LENGTH = 120;
const MAX_SCHEMA_DEPTH = 4;

export type McpServerStatus = {
  readonly status: "connecting" | "ready" | "failed" | "unconfigured";
  readonly toolCount: number;
  readonly error?: string;
  readonly missingEnv?: readonly string[];
};

type McpToolInfo = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations?: { readonly readOnlyHint?: boolean };
};

type McpContent = {
  readonly type?: string;
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
  readonly uri?: string;
  readonly name?: string;
};

type McpCallResult = {
  readonly content?: readonly McpContent[];
  readonly isError?: boolean;
};

export type McpClient = {
  listTools(): Promise<{ readonly tools: readonly McpToolInfo[] }>;
  callTool(input: {
    readonly name: string;
    readonly arguments: Record<string, unknown>;
  }, options: { readonly timeout: number; readonly signal?: AbortSignal }): Promise<McpCallResult>;
  close(): Promise<void>;
  onclose?: (() => void) | undefined;
};

export type McpClientFactory = (
  config: McpServerConfig,
  serverName: string,
) => Promise<McpClient>;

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

export function mcpToolName(serverName: string, toolName: string): string {
  const safePart = (value: string): string => value
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 18) || "tool";
  const digest = createHash("sha256")
    .update(`${serverName}\0${toolName}`)
    .digest("hex")
    .slice(0, 10);
  return `mcp__${safePart(serverName)}__${safePart(toolName)}_${digest}`;
}

export function clipMcpDescription(value: string, maximum = MAX_DESCRIPTION_LENGTH): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= maximum) return text;
  const firstSentence = text.match(/^.*?[.!?。！？](?:\s|$)/)?.[0]?.trim();
  const output = (firstSentence || text.slice(0, maximum - 1)).slice(0, maximum - 2).trimEnd();
  return `${output}…`;
}

export function sanitizeMcpSchema(
  schema: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> {
  if (!schema) return { type: "object", properties: {} };
  return sanitizeSchemaNode(schema, 0) as Readonly<Record<string, unknown>>;
}

function sanitizeSchemaNode(value: unknown, depth: number): unknown {
  if (!isRecord(value)) return value;
  if (depth >= MAX_SCHEMA_DEPTH) {
    return typeof value.type === "string" ? { type: value.type } : {};
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (["$schema", "$id", "$comment", "examples", "example", "deprecated"].includes(key)) {
      continue;
    }
    if (key === "description" && typeof item === "string") {
      result[key] = clipMcpDescription(item, MAX_PROPERTY_DESCRIPTION_LENGTH);
      continue;
    }
    if (key === "properties" && isRecord(item)) {
      result[key] = Object.fromEntries(
        Object.entries(item).map(([name, property]) => [
          name,
          sanitizeSchemaNode(property, depth + 1),
        ]),
      );
      continue;
    }
    if (["items", "additionalProperties", "not"].includes(key) && isRecord(item)) {
      result[key] = sanitizeSchemaNode(item, depth + 1);
      continue;
    }
    if (["oneOf", "anyOf", "allOf"].includes(key) && Array.isArray(item)) {
      result[key] = item.slice(0, 12).map((child) => sanitizeSchemaNode(child, depth + 1));
      continue;
    }
    result[key] = item;
  }
  return result;
}

export function createMcpTool(input: {
  readonly serverName: string;
  readonly tool: McpToolInfo;
  readonly timeoutMs: number;
  readonly call: (
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    options: { readonly timeout: number; readonly signal?: AbortSignal },
  ) => Promise<McpCallResult>;
}): Tool<unknown> {
  const { serverName, tool } = input;
  const name = mcpToolName(serverName, tool.name);
  let timeoutMs = input.timeoutMs;
  let version = 1;
  const toolId = `mcp:${serverName}:${tool.name}`;
  const definition: ToolDefinition<unknown> = {
    name,
    description: clipMcpDescription(
      tool.description || `MCP tool ${serverName}/${tool.name}`,
    ),
    inputSchema: z.unknown(),
    inputJsonSchema: sanitizeMcpSchema(tool.inputSchema),
    timeoutMs,
    ...(tool.annotations?.readOnlyHint === true
      ? { readOnly: true, parallelSafe: true }
      : {}),
  };
  return {
    id: toolId,
    definition,
    program: {
      describe: () => ({
        toolId,
        version: String(version),
        capabilities: ["set_timeout_ms"],
        constraints: [
          "The MCP server owns the remote tool implementation and input schema.",
          `Timeout must stay between ${MIN_TOOL_TIMEOUT_MS} and ${MAX_TOOL_TIMEOUT_MS} milliseconds.`,
        ],
      }),
      inspect: () => ({ serverName, remoteTool: tool.name, timeoutMs }),
      propose: (change) => {
        const requested = isRecord(change) ? change.timeoutMs : undefined;
        const candidateVersion = version + 1;
        return {
          toolId,
          baseVersion: String(version),
          candidateVersion: String(candidateVersion),
          state: { timeoutMs: requested },
        };
      },
      validate: (candidate) => {
        const requested = isRecord(candidate.state) ? candidate.state.timeoutMs : undefined;
        const valid = candidate.toolId === toolId
          && candidate.baseVersion === String(version)
          && typeof requested === "number"
          && Number.isInteger(requested)
          && requested >= MIN_TOOL_TIMEOUT_MS
          && requested <= MAX_TOOL_TIMEOUT_MS;
        return {
          valid,
          issues: valid ? [] : ["timeoutMs must be an integer in the supported range."],
        };
      },
    },
    commitCandidate: (candidate: ToolProgramCandidate) => {
      const state = candidate.state as { readonly timeoutMs?: unknown };
      if (typeof state.timeoutMs !== "number") throw new TypeError("Invalid MCP timeout candidate.");
      timeoutMs = state.timeoutMs;
      version += 1;
    },
    execute: async (args: unknown, context: ToolExecutionContext) => {
      if (!isRecord(args)) return { content: "MCP tool arguments must be an object.", isError: true };
      try {
        const result = await input.call(serverName, tool.name, args, {
          timeout: timeoutMs,
          ...(context.signal ? { signal: context.signal } : {}),
        });
        const text: string[] = [];
        const images: { mimeType: string; data: string }[] = [];
        for (const block of result.content ?? []) {
          if (block.type === "text" && typeof block.text === "string") text.push(block.text);
          else if (block.type === "image" && block.data && block.mimeType) {
            images.push({ mimeType: block.mimeType, data: block.data });
          } else if (block.type === "resource_link" && block.uri) {
            text.push(`${block.name ?? "resource"}: ${block.uri}`);
          }
        }
        return {
          content: text.join("\n") || (images.length ? "(image result)" : "(empty response)"),
          ...(images.length ? { images } : {}),
          ...(result.isError ? { isError: true } : {}),
        };
      } catch (error) {
        return {
          content: `MCP tool call failed: ${error instanceof Error ? error.message : String(error)}`,
          isError: true,
        };
      }
    },
  };
}

type ServerEntry = {
  readonly config: McpServerConfig;
  readonly client: McpClient;
  readonly registrations: Array<{ dispose(): void }>;
  readonly status: McpServerStatus;
  readonly toolNames: readonly string[];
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
        toolNames: [],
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
      const toolNames: string[] = [];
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
        toolNames.push(definition.definition.name);
      }
      const entry: ServerEntry = {
        config,
        client: connectedClient,
        registrations,
        status: { status: "ready", toolCount: registrations.length },
        toolNames,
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
        toolNames: [],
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
