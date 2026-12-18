import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeWorkspaceMcpConfig } from "@vibeharness/agent";
import type { McpClient } from "../../kernel/mcp/mcpTypes.js";
import { mcpToolName } from "../../kernel/tools/MCPTool/mcpTool.js";
import type { McpClientFactory } from "@vibeharness/agent";
import { startServer } from "../server.js";

const roots: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "VIBEHARNESS_HOST_TOKEN",
  "VIBEHARNESS_MCP_CREDENTIALS",
  "XDG_DATA_HOME",
  "THIRD_PARTY_MCP_TOKEN",
] as const;
const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("generic encrypted MCP credentials reconnect the server and register its tools", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-credentials-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  await mkdir(workspace, { recursive: true });
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  process.env.VIBEHARNESS_HOST_TOKEN = "host-control-test-token";
  delete process.env.VIBEHARNESS_MCP_CREDENTIALS;
  delete process.env.THIRD_PARTY_MCP_TOKEN;
  await writeWorkspaceMcpConfig(workspace, {
    remote: {
      url: "https://mcp.example.test/server",
      headers: { Authorization: "Bearer ${THIRD_PARTY_MCP_TOKEN}" },
    },
  });

  const observed: Array<string | undefined> = [];
  const clients: FakeMcpClient[] = [];
  const factory: McpClientFactory = async (_config, serverName, _home, environment) => {
    observed.push(environment?.THIRD_PARTY_MCP_TOKEN);
    const client = new FakeMcpClient(serverName);
    clients.push(client);
    return client;
  };
  const server = await startServer({ port: 0, mcpHomeDirectory: home, mcpClientFactory: factory });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const before = await fetch(`${baseUrl}/api/mcp`).then((response) => response.json()) as {
      servers: Record<string, { status: string; missingEnv?: string[]; toolCount: number }>;
    };
    expect(before.servers.remote).toMatchObject({
      status: "unconfigured",
      missingEnv: ["THIRD_PARTY_MCP_TOKEN"],
      toolCount: 0,
    });
    expect(observed).toEqual([]);

    const configured = await fetch(`${baseUrl}/api/mcp/credentials`, {
      method: "POST",
      headers: {
        authorization: "Bearer host-control-test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ env: { THIRD_PARTY_MCP_TOKEN: "test-credential" } }),
    });
    expect(configured.status).toBe(200);
    const result = await configured.json() as {
      servers: Record<string, { status: string; toolCount: number }>;
    };
    expect(result.servers.remote).toEqual({ status: "ready", toolCount: 1 });
    expect(observed).toEqual(["test-credential"]);
    expect(process.env.THIRD_PARTY_MCP_TOKEN).toBeUndefined();

    const catalog = await fetch(`${baseUrl}/api/tools/catalog`).then((response) => response.json()) as {
      tools: Array<{ name: string }>;
    };
    expect(catalog.tools.some((tool) => tool.name === mcpToolName("remote", "lookup"))).toBe(true);

    const removed = await fetch(`${baseUrl}/api/mcp/credentials`, {
      method: "POST",
      headers: {
        authorization: "Bearer host-control-test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ env: { THIRD_PARTY_MCP_TOKEN: null } }),
    });
    expect(removed.status).toBe(200);
    expect(clients[0]?.closed).toBe(true);
    expect((await removed.json() as { servers: Record<string, { status: string }> })
      .servers.remote?.status).toBe("unconfigured");
    const catalogAfterRemoval = await fetch(`${baseUrl}/api/tools/catalog`)
      .then((response) => response.json()) as { tools: Array<{ name: string }> };
    expect(catalogAfterRemoval.tools.some((tool) => tool.name === mcpToolName("remote", "lookup")))
      .toBe(false);
  } finally {
    await server.close();
  }
}, 30_000);

class FakeMcpClient implements McpClient {
  closed = false;
  onclose?: (() => void) | undefined;
  readonly #serverName: string;

  constructor(serverName: string) {
    this.#serverName = serverName;
  }

  async listTools() {
    return { tools: [{ name: "lookup", inputSchema: { type: "object" } }] };
  }

  async callTool() {
    return { content: [{ type: "text", text: `${this.#serverName} result` }] };
  }

  async close() {
    this.closed = true;
  }
}
