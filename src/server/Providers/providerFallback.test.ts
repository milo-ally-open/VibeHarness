import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

const temporaryDirectories: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "VIBEHARNESS_PROVIDER_FALLBACK",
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

test("provider fallback setting updates the live runtime and persists across server restarts", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-provider-fallback-api-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  delete process.env.VIBEHARNESS_PROVIDER_FALLBACK;

  let server = await startServer({ port: 0 });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const initial = await fetch(`${baseUrl}/api/provider-fallback`);
    expect(await initial.json()).toEqual({ enabled: false });

    const enabled = await fetch(`${baseUrl}/api/provider-fallback`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({ enabled: true });

    const stored = JSON.parse(await readFile(
      join(root, "config", "VibeHarness", "provider-fallback.json"),
      "utf8",
    )) as unknown;
    expect(stored).toEqual({ enabled: true });

    const invalid = await fetch(`${baseUrl}/api/provider-fallback`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: "yes" }),
    });
    expect(invalid.status).toBe(400);
  } finally {
    await server.close();
  }

  server = await startServer({ port: 0 });
  try {
    const restored = await fetch(`http://127.0.0.1:${server.port}/api/provider-fallback`);
    expect(await restored.json()).toEqual({ enabled: true });
  } finally {
    await server.close();
  }
}, 20_000);
