import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  EvolutionManagerToken,
  createRuntime,
  createToolCatalog,
  type ToolExecutionContext,
} from "@vibeharness/sdk";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import {
  McpManager,
  createMcpTool,
  mcpToolName,
  type McpClient,
} from "./mcp.js";
import {
  readMcpConfig,
  writeWorkspaceMcpConfig,
  type McpServerConfig,
} from "./mcpConfig.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const executionContext: ToolExecutionContext = {
  runId: "mcp-test-run",
  sessionId: "mcp-test-session",
};

test("MCP tools expose a bounded ToolProgram and preserve remote JSON Schema", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown>; timeout: number }> = [];
  const tool = createMcpTool({
    serverName: "docs",
    tool: {
      name: "lookup",
      description: "Look up a documentation page.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "A query", minLength: 2 },
        },
        required: ["query"],
        $schema: "https://json-schema.org/draft/2020-12/schema",
      },
    },
    timeoutMs: 30_000,
    call: async (_server, name, args, options) => {
      calls.push({ name, args, timeout: options.timeout });
      return {
        content: [
          { type: "text", text: "Found it." },
          { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
        ],
      };
    },
  });

  expect(tool.definition.inputJsonSchema).toEqual({
    type: "object",
    properties: { query: { type: "string", description: "A query", minLength: 2 } },
    required: ["query"],
  });
  expect(tool.program.describe().capabilities).toEqual(["set_timeout_ms"]);
  const rejected = await tool.program.propose({ timeoutMs: 500 });
  expect((await tool.program.validate(rejected)).valid).toBe(false);

  const result = await tool.execute({ query: "agent" }, executionContext);
  expect(result.content).toBe("Found it.");
  expect(result.images).toEqual([{ mimeType: "image/png", data: "aW1hZ2U=" }]);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toEqual({ name: "lookup", args: { query: "agent" }, timeout: 30_000 });
  expect(mcpToolName("docs", "lookup")).toMatch(/^mcp__docs__lookup_[a-f0-9]{10}$/);
});

test("MCP manager registers, spec-inspects, evolves, restarts, and removes remote tools", async () => {
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "mcp-test.catalog", version: "1" }) },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  const catalog = runtime.get(ToolCatalogToken);
  const evolution = runtime.get(EvolutionManagerToken);
  const clients: FakeMcpClient[] = [];
  const manager = new McpManager(catalog, async (_config, serverName) => {
    const client = new FakeMcpClient(serverName);
    clients.push(client);
    return client;
  });
  const originalConfig: McpServerConfig = { command: "fake-mcp", args: ["one"] };

  try {
    await manager.start({ docs: originalConfig });
    expect(manager.statuses().docs).toEqual({ status: "ready", toolCount: 1 });
    const [remoteTool] = catalog.list("task");
    expect(remoteTool?.definition.name).toBe(mcpToolName("docs", "lookup"));

    const specResult = await catalog.execute("spec", { tool: remoteTool!.definition.name }, executionContext, "meta");
    const inspected = JSON.parse(specResult.content) as {
      tool: { inputSchema: { properties: { query: { minLength: number } } } };
      programmable: boolean;
    };
    expect(inspected.tool.inputSchema.properties.query.minLength).toBe(2);
    expect(inspected.programmable).toBe(true);

    const changed = await evolution.evolve(remoteTool!.id, { timeoutMs: 45_000 });
    expect(changed.committed).toBe(true);
    await catalog.execute(remoteTool!.definition.name, { query: "runtime" }, executionContext);
    expect(clients[0]?.calls[0]?.timeout).toBe(45_000);

    await manager.restart({ docs: { command: "fake-mcp", args: ["two"] } });
    expect(clients[0]?.closed).toBe(true);
    expect(clients).toHaveLength(2);
    expect(catalog.list("task")).toHaveLength(1);
    await manager.dispose();
    expect(clients[1]?.closed).toBe(true);
    expect(catalog.list("task")).toHaveLength(0);
  } finally {
    await manager.dispose();
    await runtime.dispose();
  }
});

test("MCP manager reports missing environment and rolls back partial registration", async () => {
  const runtime = await createRuntime({
    plugins: [{ plugin: createToolCatalog({ name: "mcp-failure.catalog", version: "1" }) }],
  });
  const catalog = runtime.get(ToolCatalogToken);
  let client: FakeMcpClient | undefined;
  const manager = new McpManager(catalog, async () => {
    client = new FakeMcpClient("duplicate-tools", [
      { name: "lookup", inputSchema: { type: "object" } },
      { name: "lookup", inputSchema: { type: "object" } },
    ]);
    return client;
  });
  try {
    await manager.start({ missing: { command: "${VIBEHARNESS_MISSING_MCP_COMMAND}" } });
    expect(manager.statuses().missing?.status).toBe("unconfigured");
    await manager.start({ duplicate: { command: "fake-mcp" } });
    expect(manager.statuses().duplicate?.status).toBe("failed");
    expect(catalog.list("task")).toHaveLength(0);
    expect(client?.closed).toBe(true);
  } finally {
    await manager.dispose();
    await runtime.dispose();
  }
});

test("workspace MCP config overrides user config and writes validated JSON", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-config-"));
  roots.push(root);
  const homeDirectory = join(root, "home");
  const workspaceRoot = join(root, "workspace");
  await mkdir(join(homeDirectory, ".vibeharness"), { recursive: true });
  await writeFile(join(homeDirectory, ".vibeharness", "mcp.json"), JSON.stringify({
    mcpServers: { docs: { command: "user-command" }, local: { command: "local-command" } },
  }));
  await writeWorkspaceMcpConfig(workspaceRoot, {
    docs: { url: "https://localhost/mcp", headers: { Authorization: "Bearer token" } },
  });

  const loaded = await readMcpConfig({ homeDirectory, workspaceRoot });
  expect(loaded.errors).toEqual([]);
  expect(loaded.servers.docs?.url).toBe("https://localhost/mcp");
  expect(loaded.servers.local?.command).toBe("local-command");
});

class FakeMcpClient implements McpClient {
  readonly calls: Array<{ timeout: number }> = [];
  closed = false;
  onclose?: (() => void) | undefined;
  readonly #server: string;
  readonly #tools: readonly {
    name: string;
    description?: string;
    inputSchema?: Readonly<Record<string, unknown>>;
    annotations?: { readOnlyHint?: boolean };
  }[];

  constructor(
    server: string,
    tools: readonly {
      name: string;
      description?: string;
      inputSchema?: Readonly<Record<string, unknown>>;
      annotations?: { readOnlyHint?: boolean };
    }[] = [{
      name: "lookup",
      description: "Look up a document.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", minLength: 2 } },
        required: ["query"],
      },
      annotations: { readOnlyHint: true },
    }],
  ) {
    this.#server = server;
    this.#tools = tools;
  }

  async listTools() { return { tools: this.#tools }; }

  async callTool(_input: { name: string; arguments: Record<string, unknown> }, options: { timeout: number }) {
    this.calls.push({ timeout: options.timeout });
    return { content: [{ type: "text", text: `${this.#server} result` }] };
  }

  async close() { this.closed = true; }
}
