import { afterEach, expect, test } from "bun:test";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatGPTPlanProvider } from "./openAISubscription.js";

const directories: string[] = [];
const previousCredentialsKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;

afterEach(async () => {
  if (previousCredentialsKey === undefined) delete process.env.VIBEHARNESS_CREDENTIALS_KEY;
  else process.env.VIBEHARNESS_CREDENTIALS_KEY = previousCredentialsKey;
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test("uses the Responses compact endpoint and replays its opaque items only for that model", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "a".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-compact-"));
  directories.push(directory);
  const credentialsPath = join(directory, "profile.enc");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"), nonce);
  const profile = {
    issuer: "https://auth.openai.com",
    subject: "test-account",
    clientId: "test-client",
    idToken: "unused",
    accessToken: "test-access-token",
    refreshToken: "test-refresh-token",
    expiresAt: Date.now() + 3_600_000,
    scopes: ["chatgpt.tokens.use.direct"],
    hostId: "test-host",
  };
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(profile), "utf8"), cipher.final()]);
  await writeFile(credentialsPath, [
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join("."));

  const nativeItems = [
    { type: "compaction", encrypted_content: "opaque-history" },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Earlier work was compacted." }] },
  ];
  const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
  const provider = new ChatGPTPlanProvider("VibeHarness", credentialsPath, async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push({ url, body });
    if (url.endsWith("/responses/compact")) {
      return Response.json({
        output: nativeItems,
        usage: { input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 3 } },
      });
    }
    return new Response(
      `data: ${JSON.stringify({
        type: "response.completed",
        response: { usage: { input_tokens: 3, output_tokens: 1 } },
      })}\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  });

  const compacted = await provider.compact({
    model: "gpt-test",
    messages: [{ role: "user", content: "Long conversation." }],
  });
  expect(compacted.usage).toEqual({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 3 });

  for await (const _event of provider.generate({ model: "gpt-test", messages: compacted.messages })) {
    // Consume the streamed response.
  }

  expect(bodies.map(({ url }) => url)).toEqual([
    "https://api.openai.com/v1/responses/compact",
    "https://api.openai.com/v1/responses",
  ]);
  expect(bodies[1]?.body.input).toEqual(nativeItems);
  expect(bodies[0]?.body.model).toBe("gpt-test");
});
