import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

const temporaryDirectories: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "VIBEHARNESS_PROVIDER_FALLBACK",
  "VIBEHARNESS_CREDENTIALS_KEY",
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
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

test("provider routes redact credentials and manage configured profiles", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-providers-api-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  delete process.env.VIBEHARNESS_PROVIDER_FALLBACK;
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "11".repeat(32);

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const created = await fetch(`${baseUrl}/api/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Local Responses",
        baseUrl: "https://provider.example/v1",
        apiKey: "sensitive-provider-key",
        models: [{ id: "local-model" }],
      }),
    });
    expect(created.status).toBe(200);
    const createdBody = await created.json() as {
      provider: { id: string; hasApiKey: boolean; apiKey?: string };
    };
    expect(createdBody.provider).toMatchObject({ hasApiKey: true });
    expect(createdBody.provider.apiKey).toBeUndefined();

    const listed = await fetch(`${baseUrl}/api/providers`);
    const listedBody = await listed.json() as {
      providers: Array<{ id: string; hasApiKey: boolean; apiKey?: string }>;
    };
    expect(listedBody.providers).toHaveLength(1);
    expect(listedBody.providers[0]).toMatchObject({ hasApiKey: true });
    expect(listedBody.providers[0]?.apiKey).toBeUndefined();

    const invalidDiscovery = await fetch(`${baseUrl}/api/providers/discover`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "secret" }),
    });
    expect(invalidDiscovery.status).toBe(400);

    const deleted = await fetch(`${baseUrl}/api/providers/${createdBody.provider.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: true });

    const missing = await fetch(`${baseUrl}/api/providers/${createdBody.provider.id}`, {
      method: "DELETE",
    });
    expect(missing.status).toBe(404);
  } finally {
    await server.close();
  }
}, 20_000);
