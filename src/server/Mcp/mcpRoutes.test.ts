import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

const roots: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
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

test("MCP status API reloads workspace configuration without exposing credentials", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-api-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  await mkdir(join(workspace, ".vibeharness"), { recursive: true });
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  await writeFile(join(workspace, ".vibeharness", "mcp.json"), JSON.stringify({
    mcpServers: {
      private: {
        command: "${VIBEHARNESS_UNSET_MCP_COMMAND}",
        env: { TOKEN: "secret-value" },
      },
    },
  }));

  const server = await startServer({ port: 0, mcpHomeDirectory: home });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const initialResponse = await fetch(`${baseUrl}/api/mcp`);
    expect(initialResponse.status).toBe(200);
    const initial = await initialResponse.json() as {
      servers: Record<string, { status: string }>;
      configFiles: string[];
    };
    expect(initial.servers.private?.status).toBe("unconfigured");
    expect(JSON.stringify(initial)).not.toContain("secret-value");
    expect(initial.configFiles).toHaveLength(2);
    const mine = await fetch(`${baseUrl}/api/marketplace?channel=mine`)
      .then((response) => response.json()) as { entries: Array<{ id: string }> };
    expect(mine.entries.some((entry) => entry.id === "private")).toBe(false);
    const claimed = await fetch(`${baseUrl}/api/mcp/servers/manual`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "workspace",
        name: "private",
        server: { transport: "stdio", command: "another-command" },
      }),
    });
    expect(claimed.status).toBe(409);

    const reloaded = await fetch(`${baseUrl}/api/mcp/reload`, { method: "POST" });
    expect(reloaded.status).toBe(200);
    expect((await reloaded.json() as { servers: Record<string, { status: string }> })
      .servers.private?.status).toBe("unconfigured");
  } finally {
    await server.close();
  }
}, 20_000);

test("MCP API creates, toggles, redacts, and removes scoped server configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-crud-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0, mcpHomeDirectory: home });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const created = await fetch(`${baseUrl}/api/mcp/servers/manual`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "workspace",
        name: "local-docs",
        server: {
          transport: "stdio",
          command: "${VIBEHARNESS_MCP_CRUD_MISSING}",
          env: { TOKEN: "do-not-return-this" },
          enabled: false,
        },
      }),
    });
    expect(created.status).toBe(201);

    const snapshot = await fetch(`${baseUrl}/api/mcp`).then((response) => response.json()) as {
      configuredServers: Array<{
        name: string;
        scope: string;
        transport: string;
        enabled: boolean;
        active: boolean;
        command?: string;
        envNames: string[];
        envKeys: string[];
        headerKeys: string[];
      }>;
    };
    expect(snapshot.configuredServers).toContainEqual({
      name: "local-docs",
      scope: "workspace",
      transport: "stdio",
      enabled: false,
      active: true,
      command: "${VIBEHARNESS_MCP_CRUD_MISSING}",
      envNames: ["VIBEHARNESS_MCP_CRUD_MISSING"],
      envKeys: ["TOKEN"],
      headerKeys: [],
    });
    expect(JSON.stringify(snapshot)).not.toContain("do-not-return-this");

    const mine = await fetch(`${baseUrl}/api/marketplace?channel=mine`)
      .then((response) => response.json()) as {
        entries: Array<{
          id: string;
          type: string;
          source: string;
          scope?: string;
          installed: boolean;
          mcpEnabled?: boolean;
        }>;
      };
    expect(mine.entries).toContainEqual(expect.objectContaining({
      id: "local-docs",
      type: "mcp",
      source: "manual",
      scope: "workspace",
      installed: true,
      mcpEnabled: false,
    }));

    const toggled = await fetch(`${baseUrl}/api/mcp/servers/local-docs/enabled`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "workspace", enabled: true }),
    });
    expect(toggled.status).toBe(200);
    const enabledMine = await fetch(`${baseUrl}/api/marketplace?channel=mine`)
      .then((response) => response.json()) as {
        entries: Array<{ id: string; mcpEnabled?: boolean }>;
      };
    expect(enabledMine.entries.find((entry) => entry.id === "local-docs")?.mcpEnabled).toBe(true);

    const removed = await fetch(`${baseUrl}/api/mcp/servers/local-docs?scope=workspace`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
    const finalSnapshot = await fetch(`${baseUrl}/api/mcp`).then((response) => response.json()) as {
      configuredServers: Array<{ name: string }>;
    };
    expect(finalSnapshot.configuredServers).toEqual([]);
    const finalMine = await fetch(`${baseUrl}/api/marketplace?channel=mine`)
      .then((response) => response.json()) as { entries: Array<{ id: string }> };
    expect(finalMine.entries.some((entry) => entry.id === "local-docs")).toBe(false);
  } finally {
    await server.close();
  }
}, 20_000);

test("plug-and-play watcher loads workspace and global mcp.json writes automatically with global precedence", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-plugplay-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0, mcpHomeDirectory: home });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    // Initially neither workspace nor global has MCP servers configured.
    const initial = await fetch(`${baseUrl}/api/mcp`).then((r) => r.json()) as {
      servers: Record<string, { status: string }>;
    };
    expect(initial.servers).toEqual({});

    // User/Agent writes workspace/.vibeharness/mcp.json directly -> auto-loaded without manual reload.
    await mkdir(join(workspace, ".vibeharness"), { recursive: true });
    await writeFile(join(workspace, ".vibeharness", "mcp.json"), JSON.stringify({
      mcpServers: {
        shared_srv: { command: "${VIBEHARNESS_WORKSPACE_SHARED_CMD}" },
        ws_only: { command: "${VIBEHARNESS_WS_ONLY_CMD}" },
      },
    }));

    let snapshot!: {
      servers: Record<string, { status: string; missingEnv?: string[] }>;
      configuredServers: Array<{ name: string; scope: string; active: boolean }>;
    };
    for (let i = 0; i < 25; i += 1) {
      snapshot = await fetch(`${baseUrl}/api/mcp`).then((r) => r.json());
      if (
        snapshot.servers.ws_only?.status === "unconfigured"
        && snapshot.servers.shared_srv?.status === "unconfigured"
      ) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    expect(snapshot.servers.ws_only?.status).toBe("unconfigured");
    expect(snapshot.servers.shared_srv?.missingEnv).toEqual(["VIBEHARNESS_WORKSPACE_SHARED_CMD"]);

    // Global home/.vibeharness/mcp.json written directly -> auto-reloads and overrides workspace shared_srv.
    await mkdir(join(home, ".vibeharness"), { recursive: true });
    await writeFile(join(home, ".vibeharness", "mcp.json"), JSON.stringify({
      mcpServers: {
        shared_srv: { command: "${VIBEHARNESS_GLOBAL_SHARED_CMD}" },
      },
    }));

    for (let i = 0; i < 25; i += 1) {
      snapshot = await fetch(`${baseUrl}/api/mcp`).then((r) => r.json());
      if (snapshot.servers.shared_srv?.missingEnv?.[0] === "VIBEHARNESS_GLOBAL_SHARED_CMD") break;
      await new Promise((r) => setTimeout(r, 120));
    }
    expect(snapshot.servers.shared_srv?.missingEnv).toEqual(["VIBEHARNESS_GLOBAL_SHARED_CMD"]);
    expect(snapshot.configuredServers).toContainEqual(expect.objectContaining({
      name: "shared_srv",
      scope: "user",
      active: true,
    }));
    expect(snapshot.configuredServers).toContainEqual(expect.objectContaining({
      name: "shared_srv",
      scope: "workspace",
      active: false,
    }));
  } finally {
    await server.close();
  }
}, 20_000);
