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
import { enhance } from "../tools/EnhanceTool/enhanceTool.js";
import { spec } from "../tools/SpecTool/specTool.js";
import { mcpToolName } from "../tools/MCPTool/mcpTool.js";
import {
  McpAuthRequiredError,
  McpManager,
  adaptSdkMcpClient,
} from "./mcp.js";
import {
  readMcpConfigFile,
  removeMcpServerConfig,
  saveMcpServerConfig,
  readMcpConfig,
  writeWorkspaceMcpConfig,
  mcpEnvironmentNames,
  missingMcpEnvironment,
  type McpServerConfig,
} from "./mcpConfig.js";
import type { McpClient } from "./mcpTypes.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const executionContext: ToolExecutionContext = {
  runId: "mcp-test-run",
  sessionId: "mcp-test-session",
};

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

test("MCP manager reconnects unchanged config when any referenced credential changes", async () => {
  const runtime = await createRuntime({
    plugins: [{ plugin: createToolCatalog({ name: "mcp-credential-refresh.catalog", version: "1" }) }],
  });
  const catalog = runtime.get(ToolCatalogToken);
  const credentials: Record<string, string> = {};
  const clients: FakeMcpClient[] = [];
  let observedCredential: string | undefined;
  const manager = new McpManager(
    catalog,
    async (_config, serverName, _home, environment) => {
      observedCredential = environment?.THIRD_PARTY_MCP_TOKEN;
      const client = new FakeMcpClient(serverName);
      clients.push(client);
      return client;
    },
    ".",
    credentials,
  );
  const config = {
    url: "https://mcp.example.test/server",
    headers: { Authorization: "Bearer ${THIRD_PARTY_MCP_TOKEN}" },
  } satisfies McpServerConfig;
  try {
    expect(mcpEnvironmentNames(config)).toEqual(["THIRD_PARTY_MCP_TOKEN"]);
    expect(missingMcpEnvironment(config, credentials)).toEqual(["THIRD_PARTY_MCP_TOKEN"]);
    await manager.start({ remote: config });
    expect(manager.statuses().remote).toMatchObject({
      status: "unconfigured",
      missingEnv: ["THIRD_PARTY_MCP_TOKEN"],
    });
    expect(catalog.list("task")).toHaveLength(0);

    credentials.THIRD_PARTY_MCP_TOKEN = "test-credential";
    await manager.restart({ remote: config });
    expect(observedCredential).toBe("test-credential");
    expect(manager.statuses().remote).toEqual({ status: "ready", toolCount: 1 });
    expect(catalog.list("task").some((tool) =>
      tool.definition.name === mcpToolName("remote", "lookup"),
    )).toBe(true);

    delete credentials.THIRD_PARTY_MCP_TOKEN;
    await manager.restart({ remote: config });
    expect(clients[0]?.closed).toBe(true);
    expect(manager.statuses().remote).toMatchObject({ status: "unconfigured", toolCount: 0 });
    expect(catalog.list("task")).toHaveLength(0);
  } finally {
    await manager.dispose();
    await runtime.dispose();
  }
});

test("MCP manager marks unauthenticated HTTP servers as needing authorization", async () => {
  const runtime = await createRuntime({
    plugins: [{ plugin: createToolCatalog({ name: "mcp-auth.catalog", version: "1" }) }],
  });
  const manager = new McpManager(
    runtime.get(ToolCatalogToken),
    async (_config, serverName) => {
      throw new McpAuthRequiredError(serverName);
    },
  );
  try {
    await manager.start({ remote: { url: "https://example.test/mcp" } });
    expect(manager.statuses().remote).toEqual({
      status: "needs_auth",
      toolCount: 0,
      error: "MCP server 'remote' requires authorization.",
    });
  } finally {
    await manager.dispose();
    await runtime.dispose();
  }
});

test("MCP manager shares one authorization task per server", async () => {
  const runtime = await createRuntime({
    plugins: [{ plugin: createToolCatalog({ name: "mcp-auth-lock.catalog", version: "1" }) }],
  });
  const manager = new McpManager(runtime.get(ToolCatalogToken), async () => new FakeMcpClient("remote"));
  const first = manager.authorize("missing");
  const second = manager.authorize("missing", { force: true });
  expect(second).toBe(first);
  await expect(first).rejects.toThrow("Unknown MCP server 'missing'");
  await manager.dispose();
  await runtime.dispose();
});

test("global user MCP config takes precedence over workspace config and writes validated JSON", async () => {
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
    projectOnly: { command: "project-command" },
  });

  const loaded = await readMcpConfig({ homeDirectory, workspaceRoot });
  expect(loaded.errors).toEqual([]);
  expect(loaded.servers.docs?.command).toBe("user-command");
  expect(loaded.servers.docs?.url).toBeUndefined();
  expect(loaded.servers.local?.command).toBe("local-command");
  expect(loaded.servers.projectOnly?.command).toBe("project-command");
});

test("MCP config edits preserve hidden secrets and support explicit removal", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-edit-"));
  roots.push(root);
  await writeWorkspaceMcpConfig(root, {
    docs: {
      command: "bunx",
      args: ["docs-server"],
      env: { TOKEN: "private-token", REGION: "west" },
    },
  });

  await saveMcpServerConfig(root, "docs", {
    transport: "stdio",
    env: { REGION: "east" },
    removeEnv: ["TOKEN"],
  });
  const saved = await readMcpConfigFile(root);
  expect(saved.docs?.args).toEqual(["docs-server"]);
  expect(saved.docs?.env).toEqual({ REGION: "east" });

  const result = await removeMcpServerConfig(root, "docs");
  expect(result.removed).toBe(true);
  expect(await readMcpConfigFile(root)).toEqual({});
});

test("MCP OAuth configuration is persisted and rejected for stdio servers", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-oauth-config-"));
  roots.push(root);
  await writeWorkspaceMcpConfig(root, {
    remote: {
      url: "https://example.test/mcp",
      auth: {
        type: "oauth",
        scopes: ["tools:read"],
        clientId: "registered-client",
      },
    },
  });
  expect((await readMcpConfigFile(root)).remote?.auth).toEqual({
    type: "oauth",
    scopes: ["tools:read"],
    clientId: "registered-client",
  });
  await expect(writeWorkspaceMcpConfig(root, {
    local: { command: "bunx", auth: { type: "oauth" } },
  })).rejects.toThrow("OAuth authentication requires an HTTP MCP server");
});

test("adaptSdkMcpClient passes timeout/signal as the third RequestOptions argument", async () => {
  const sdkCalls: Array<{ params: unknown; schema: unknown; options: unknown }> = [];
  const fakeSdkClient = {
    async listTools() {
      return { tools: [] };
    },
    async callTool(params: unknown, schema?: unknown, options?: unknown) {
      sdkCalls.push({ params, schema, options });
      return { content: [{ type: "text", text: "ok" }] };
    },
    async close() {},
  };
  const adapted = adaptSdkMcpClient(fakeSdkClient as unknown as Parameters<typeof adaptSdkMcpClient>[0]);
  const controller = new AbortController();
  const result = await adapted.callTool(
    { name: "queryShopList", arguments: { address: "Zhuhai" } },
    { timeout: 45_000, signal: controller.signal },
  );
  expect(result).toEqual({ content: [{ type: "text", text: "ok" }] });
  expect(sdkCalls).toEqual([{
    params: { name: "queryShopList", arguments: { address: "Zhuhai" } },
    schema: undefined,
    options: { timeout: 45_000, signal: controller.signal },
  }]);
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
