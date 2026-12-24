import { afterEach, expect, test } from "bun:test";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoogleProvider } from "./Google/google.js";
import { AnthropicProvider } from "./Anthropic/anthropic.js";
import { fetchWithOAuthRecovery, isRevokedOAuthGrant } from "./oauthRefresh.js";

const roots: string[] = [];
const previousKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;
afterEach(async () => {
  if (previousKey === undefined) delete process.env.VIBEHARNESS_CREDENTIALS_KEY;
  else process.env.VIBEHARNESS_CREDENTIALS_KEY = previousKey;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("only an explicit invalid grant is treated as revoked", async () => {
  expect(await isRevokedOAuthGrant(Response.json({ error: "invalid_grant" }, { status: 400 }))).toBe(true);
  expect(await isRevokedOAuthGrant(Response.json({ error: "access_denied" }, { status: 403 }))).toBe(false);
  expect(await isRevokedOAuthGrant(Response.json({ error: "invalid_grant" }, { status: 503 }))).toBe(false);
});

test("only OAuth 401 responses are retried once", async () => {
  for (const status of [401, 403, 503]) {
    const tokens: string[] = [];
    let refreshes = 0;
    const response = await fetchWithOAuthRecovery(async (_input, init) => {
      tokens.push(new Headers(init?.headers).get("authorization") ?? "");
      return new Response(null, { status });
    }, "https://example.com", { headers: { authorization: "Bearer old" } }, async (token) => {
      expect(token).toBe("old");
      refreshes++;
      return "new";
    });
    expect(response.status).toBe(status);
    expect(refreshes).toBe(status === 401 ? 1 : 0);
    expect(tokens).toEqual(status === 401 ? ["Bearer old", "Bearer new"] : ["Bearer old"]);
  }
  let refreshes = 0;
  await fetchWithOAuthRecovery(async () => new Response(null, { status: 401 }),
    "https://example.com", { headers: { "x-api-key": "key" } }, async () => { refreshes++; return "new"; });
  expect(refreshes).toBe(0);
});

for (const [name, Provider] of [["Google", GoogleProvider], ["Anthropic", AnthropicProvider]] as const) {
  test(`${name} does not restore a grant after switching credentials during refresh`, async () => {
    process.env.VIBEHARNESS_CREDENTIALS_KEY = "c".repeat(64);
    const root = await mkdtemp(join(tmpdir(), "vibeharness-oauth-refresh-"));
    roots.push(root);
    const credentialsPath = join(root, "credentials.enc");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"), nonce);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify({
      authMode: "oauth", accessToken: "expired", refreshToken: "refresh", expiresAt: 1,
    })), cipher.final()]);
    await writeFile(credentialsPath, [nonce, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join("."));
    let finishRefresh!: (response: Response) => void;
    let started!: () => void;
    const refreshStarted = new Promise<void>((resolve) => { started = resolve; });
    const provider = new Provider({ credentialsPath }, async () => {
      started();
      return new Promise<Response>((resolve) => { finishRefresh = resolve; });
    });
    const generation = provider.generate({ messages: [] })[Symbol.asyncIterator]().next();
    await refreshStarted;
    await provider.setApiKey("replacement-key");
    finishRefresh(Response.json({ access_token: "new", expires_in: 3600 }));
    await expect(generation).rejects.toThrow("disconnected during token refresh");
    expect(await provider.getProfile()).toMatchObject({ authMode: "api_key", hasApiKey: true });
  });
  test(`${name} refreshes a rejected access token and retries generation`, async () => {
    process.env.VIBEHARNESS_CREDENTIALS_KEY = "c".repeat(64);
    const root = await mkdtemp(join(tmpdir(), "vibeharness-oauth-refresh-"));
    roots.push(root);
    const credentialsPath = join(root, "credentials.enc");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"), nonce);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify({
      authMode: "oauth", accessToken: "old", refreshToken: "refresh", expiresAt: Date.now() + 3_600_000,
      projectId: "test-project",
    })), cipher.final()]);
    await writeFile(credentialsPath, [nonce, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join("."));
    const calls: string[] = [];
    const provider = new Provider({ credentialsPath }, async (input, init) => {
      if (String(input).includes("token")) {
        calls.push("refresh");
        return Response.json({ access_token: "new", expires_in: 3600 });
      }
      const token = new Headers(init?.headers).get("authorization");
      calls.push(token ?? "missing");
      if (token === "Bearer old") return new Response(null, { status: 401 });
      const event = name === "Google" ? { candidates: [{ content: { parts: [{ text: "ok" }] } }] } : { type: "message_stop" };
      return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { "content-type": "text/event-stream" } });
    });
    for await (const _event of provider.generate({ messages: [] })) { /* consume stream */ }
    expect(calls).toEqual(["Bearer old", "refresh", "Bearer new"]);
    expect(await provider.getProfile()).toMatchObject({ authMode: "oauth" });
  });
  test(`${name} clears a revoked grant while retaining the API key and settings`, async () => {
    process.env.VIBEHARNESS_CREDENTIALS_KEY = "c".repeat(64);
    const root = await mkdtemp(join(tmpdir(), "vibeharness-oauth-refresh-"));
    roots.push(root);
    const credentialsPath = join(root, "credentials.enc");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"), nonce);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify({
      authMode: "oauth", accessToken: "expired", refreshToken: "revoked", expiresAt: 1,
      apiKey: "test-key", reasoningEffort: "high",
    })), cipher.final()]);
    await writeFile(credentialsPath, [nonce, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join("."));
    const provider = new Provider({ credentialsPath }, async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    await expect(provider.generate({ messages: [] })[Symbol.asyncIterator]().next()).rejects.toThrow("Sign in again");
    expect(await provider.getProfile()).toMatchObject({ authMode: "api_key", hasApiKey: true, reasoningEffort: "high" });
  });
}
