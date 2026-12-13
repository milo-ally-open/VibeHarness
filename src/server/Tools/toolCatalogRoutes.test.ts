import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

const temporaryDirectories: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(
  environmentKeys.map((key) => [key, process.env[key]]),
);

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("tool catalog route returns live task and meta tool schemas", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-tool-catalog-api-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/tools/catalog`);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
    };
    const read = body.tools.find((tool) => tool.name === "read");
    const spec = body.tools.find((tool) => tool.name === "spec");
    const askUser = body.tools.find((tool) => tool.name === "ask_user");
    expect(read?.description).toBeString();
    expect(read?.parameters).toMatchObject({
      type: "object",
      properties: { path: { type: "string" } },
    });
    expect(spec?.parameters).toMatchObject({
      type: "object",
      properties: { tool: { type: "string" } },
    });
    expect(askUser?.parameters.properties).not.toHaveProperty("callId");
    const required = askUser?.parameters.required;
    expect(Array.isArray(required) ? required : []).not.toContain("callId");
  } finally {
    await server.close();
  }
});
