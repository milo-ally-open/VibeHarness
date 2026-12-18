import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { readMcpCredentials, updateMcpCredentials } = require("./mcpCredentials.cjs") as {
  readMcpCredentials(path: string, key: string): Promise<Record<string, string>>;
  updateMcpCredentials(path: string, updates: Record<string, string | null>, key: string): Promise<void>;
};

const roots: string[] = [];
const key = "a".repeat(64);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("MCP credentials are encrypted at rest and can be removed", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-credentials-"));
  roots.push(root);
  const path = join(root, "mcp-credentials.enc");
  const token = "test-secret-token-that-must-not-be-plaintext";

  expect(await readMcpCredentials(path, key)).toEqual({});
  await updateMcpCredentials(path, { SERVICE_ACCESS_TOKEN: token }, key);
  const stored = await readFile(path, "utf8");
  expect(stored).not.toContain(token);
  expect(await readMcpCredentials(path, key)).toEqual({ SERVICE_ACCESS_TOKEN: token });

  await updateMcpCredentials(path, { SERVICE_ACCESS_TOKEN: null }, key);
  expect(await readMcpCredentials(path, key)).toEqual({});
});

test("MCP credential storage supports arbitrary MCP variables but blocks process controls", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-mcp-credentials-"));
  roots.push(root);
  const path = join(root, "mcp-credentials.enc");
  await updateMcpCredentials(path, {
    CUSTOMER_MCP_ACCESS_TOKEN: "service-a-token",
    ANOTHER_SERVER_API_KEY: "service-b-key",
  }, key);
  expect(await readMcpCredentials(path, key)).toEqual({
    CUSTOMER_MCP_ACCESS_TOKEN: "service-a-token",
    ANOTHER_SERVER_API_KEY: "service-b-key",
  });
  await expect(updateMcpCredentials(path, { PATH: "must-not-be-accepted" }, key))
    .rejects.toThrow("Unsupported MCP credential");
  await expect(updateMcpCredentials(path, { NODE_OPTIONS: "--require=bad.js" }, key))
    .rejects.toThrow("Unsupported MCP credential");
  await expect(updateMcpCredentials(path, { VIBEHARNESS_HOST_TOKEN: "must-not-be-accepted" }, key))
    .rejects.toThrow("Unsupported MCP credential");
});
