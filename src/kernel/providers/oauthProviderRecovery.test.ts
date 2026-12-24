import { afterEach, expect, test } from "bun:test";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoogleProvider } from "./Google/google.js";
import { AnthropicProvider } from "./Anthropic/anthropic.js";

const directories: string[] = [];
const previousKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;
const key = "6".repeat(64);

afterEach(async () => {
  if (previousKey === undefined) delete process.env.VIBEHARNESS_CREDENTIALS_KEY;
  else process.env.VIBEHARNESS_CREDENTIALS_KEY = previousKey;
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function seedExpiredProfile() {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = key;
  const dir = await mkdtemp(join(tmpdir(), "vh-oauth-recovery-"));
  directories.push(dir);
  const path = join(dir, "credentials.enc");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), nonce);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({
    authMode: "oauth", accessToken: "expired", refreshToken: "revoked", expiresAt: 1,
    apiKey: "saved-fallback", clientId: "test-client",
  })), cipher.final()]);
  await writeFile(path, [nonce, cipher.getAuthTag(), ciphertext].map(part => part.toString("base64url")).join("."));
  return path;
}

for (const [name, Provider] of [["Google", GoogleProvider], ["Anthropic", AnthropicProvider]] as const) {
  test(`${name} reports model permission denial without deleting the API key`, async () => {
    const credentialsPath = await seedExpiredProfile();
    await rm(credentialsPath);
    const provider = new Provider({ credentialsPath }, async () => new Response(null, { status: 403 }));
    await provider.setApiKey("test-key");
    await expect(provider.listModels()).rejects.toThrow("403");
    expect(await provider.getProfile()).toMatchObject({ connected: true, authMode: "api_key", hasApiKey: true });
  });

  test(`${name} clears a revoked OAuth grant while preserving its API key`, async () => {
    const credentialsPath = await seedExpiredProfile();
    const provider = new Provider({ credentialsPath }, async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    await expect(provider.listModels()).rejects.toThrow("Sign in again");
    expect(await provider.getProfile()).toMatchObject({ connected: true, authMode: "api_key", hasApiKey: true });
  });

  test(`${name} retains OAuth credentials on a transient refresh failure`, async () => {
    const credentialsPath = await seedExpiredProfile();
    const provider = new Provider({ credentialsPath }, async () => Response.json({ error: "invalid_grant" }, { status: 503 }));
    await expect(provider.listModels()).rejects.toThrow("503");
    expect(await provider.getProfile()).toMatchObject({ connected: true, authMode: "oauth" });
  });
}
