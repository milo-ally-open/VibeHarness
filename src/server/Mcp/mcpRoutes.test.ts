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

    const reloaded = await fetch(`${baseUrl}/api/mcp/reload`, { method: "POST" });
    expect(reloaded.status).toBe(200);
    expect((await reloaded.json() as { servers: Record<string, { status: string }> })
      .servers.private?.status).toBe("unconfigured");
  } finally {
    await server.close();
  }
}, 20_000);
