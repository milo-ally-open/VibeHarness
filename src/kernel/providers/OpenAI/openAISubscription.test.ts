import { afterEach, expect, test } from "bun:test";
import { createCipheriv, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError } from "@vibeharness/sdk";
import { ChatGPTPlanProvider } from "./openAISubscription.js";

const directories: string[] = [];
const previousCredentialsKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;

test("shares model catalog requests and refreshes after credentials change", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "a".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-model-catalog-"));
  directories.push(directory);
  let requests = 0;
  const provider = new ChatGPTPlanProvider("VibeHarness", join(directory, "profile.enc"), async () => {
    requests++;
    return Response.json({ data: [{ id: "gpt-test" }] });
  });
  await provider.setApiKey("first-test-key");
  const [first, second] = await Promise.all([
    provider.resolveModel("gpt-test"),
    provider.resolveModel("gpt-test"),
  ]);
  expect(first.id).toBe(second.id);
  expect(first.contextWindow).toBeUndefined();
  expect(requests).toBe(1);
  await provider.setApiKey("second-test-key");
  await provider.resolveModel("gpt-test");
  expect(requests).toBe(2);
});

test("preserves a published provider context window and leaves unknown windows for display fallback", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "a".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-model-context-window-"));
  directories.push(directory);
  const provider = new ChatGPTPlanProvider("VibeHarness", join(directory, "profile.enc"), async () =>
    Response.json({ data: [
      { id: "gpt-small-context", context_window: 64_000 },
      { id: "gpt-default-context" },
    ] }));
  await provider.setApiKey("context-window-test-key");

  expect(await provider.resolveModel("gpt-small-context")).toMatchObject({ contextWindow: 64_000 });
  expect(await provider.resolveModel("gpt-default-context")).not.toHaveProperty("contextWindow");
});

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
  let compactResponse: Response | undefined;
  const provider = new ChatGPTPlanProvider("VibeHarness", credentialsPath, async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (!(url.endsWith("/responses/compact") && compactResponse)) bodies.push({ url, body });
    if (url.endsWith("/models")) {
      return Response.json({
        models: [{ slug: "gpt-test", display_name: "GPT test", visibility: "list" }],
      });
    }
    if (Array.isArray(body.tools)
      && body.tools.some((tool) => (tool as { type?: unknown }).type === "web_search")) {
      return new Response([
        `data: ${JSON.stringify({
          type: "response.completed",
          response: {
            output: [{
              type: "web_search_call",
              action: {
                type: "search",
                sources: [{ url: "https://example.com/search-result" }],
              },
            }],
          },
        })}\n\n`,
        "data: [DONE]\n\n",
      ].join(""), { headers: { "content-type": "text/event-stream" } });
    }
    if (url.endsWith("/responses/compact")) {
      if (compactResponse) return compactResponse;
      return Response.json({
        output: nativeItems,
        usage: {
          input_tokens: 10,
          output_tokens: 2,
          input_tokens_details: { cached_tokens: 3, cache_write_tokens: 5 },
        },
      });
    }
    const events = [
      { type: "response.reasoning_summary_text.delta", delta: "Checking the file." },
      {
        type: "response.output_item.added",
        item: {
          id: "item-tool",
          call_id: "call-tool",
          type: "function_call",
          name: "read_file",
          arguments: "",
        },
      },
      {
        type: "response.function_call_arguments.delta",
        item_id: "item-tool",
        delta: '{"path":"README.md"}',
      },
      {
        type: "response.output_item.done",
        item: {
          id: "item-tool",
          call_id: "call-tool",
          type: "function_call",
          name: "read_file",
        },
      },
      {
        type: "response.completed",
        response: {
          output: [{
            id: "item-tool",
            call_id: "call-tool",
            type: "function_call",
            name: "read_file",
            arguments: '{"path":"README.md"}',
          }],
          usage: {
            input_tokens: 6,
            output_tokens: 1,
            input_tokens_details: { cached_tokens: 2, cache_write_tokens: 1 },
          },
        },
      },
    ];
    return new Response(
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  expect(provider.getCompactionReplayIdentity("gpt-test"))
    .toBe("openai-chatgpt-plan\u0000https://api.openai.com/v1/responses\u0000gpt-test");
  expect((await provider.resolveModel("gpt-test")).vision).toBe(true);

  const compacted = await provider.compact({
    model: "gpt-test",
    messages: [{ role: "user", content: "Long conversation." }],
  });
  expect(compacted.usage).toEqual({
    inputTokens: 2,
    outputTokens: 2,
    cacheReadTokens: 3,
    cacheWriteTokens: 5,
  });

  compactResponse = Response.json({
    error: {
      type: "rejected_by_hardened_oauth_boundary",
      code: "hardened_oauth_rule_missing",
      message: "This ChatGPT credential is not authorized for the requested operation.",
    },
  }, { status: 401 });
  await expect(provider.compact({
    model: "gpt-test",
    messages: [{ role: "user", content: "Long conversation." }],
  })).rejects.toMatchObject({ name: "CompactionUnavailableError" });
  const searchResult = await provider.searchWeb("gpt-test", "  current   release  ");
  expect(searchResult.sources).toEqual([{ url: "https://example.com/search-result" }]);

  await provider.updateReasoningSettings({
    reasoningEffort: "high",
    reasoningSummary: "concise",
  });
  expect(await provider.getProfile()).toMatchObject({
    reasoningEffort: "high",
    reasoningSummary: "concise",
  });

  const generatedEvents = [];
  for await (const event of provider.generate({
    model: "gpt-test",
    maxOutputTokens: 96,
    messages: compacted.messages,
    tools: [{
      name: "read_file",
      description: "Read a file.",
      jsonSchema: { type: "object" },
    }],
  })) {
    generatedEvents.push(event);
  }
  expect(generatedEvents).toContainEqual({
    type: "tool_call_delta",
    id: "call-tool",
    name: "read_file",
    argumentsDelta: '{"path":"README.md"}',
  });
  expect(generatedEvents).toContainEqual({
    type: "tool_call_ready",
    id: "call-tool",
    name: "read_file",
    arguments: { path: "README.md" },
  });
  expect(generatedEvents.findIndex((event) => event.type === "tool_call_ready"))
    .toBeLessThan(generatedEvents.findIndex((event) => event.type === "tool_call"));
  expect(generatedEvents).toContainEqual({
    type: "reasoning_delta",
    text: "Checking the file.",
  });
  for await (const _event of provider.generate({
    model: "gpt-test",
    messages: [{
      role: "user",
      content: "Inspect this image.",
      images: [{ mimeType: "image/png", data: "aGVsbG8=" }],
    }],
  })) {
    // Consume the request to verify image input on the subscription adapter.
  }
  expect(generatedEvents).toContainEqual({
    type: "usage",
    inputTokens: 3,
    outputTokens: 1,
    cacheReadTokens: 2,
    cacheWriteTokens: 1,
  });

  expect(bodies.map(({ url }) => url)).toEqual([
    "https://api.openai.com/v1/models",
    "https://api.openai.com/v1/responses/compact",
    "https://api.openai.com/v1/responses",
    "https://api.openai.com/v1/responses",
    "https://api.openai.com/v1/responses",
  ]);
  expect(bodies[2]?.body).toMatchObject({
    tools: [{ type: "web_search" }],
    stream: true,
    input: [{
      role: "user",
      content: "Perform a web search for the query: current release",
    }],
  });
  expect(bodies[3]?.body.input).toEqual(nativeItems);
  expect(bodies[1]?.body.model).toBe("gpt-test");
  expect(bodies[3]?.body.max_output_tokens).toBe(96);
  expect(bodies[3]?.body.reasoning).toEqual({ effort: "high", summary: "concise" });
  expect(bodies[4]?.body.input).toEqual([{
    role: "user",
    content: [
      { type: "input_text", text: "Inspect this image." },
      { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
    ],
  }]);

  await provider.updateReasoningSettings({
    reasoningEffort: "",
    reasoningSummary: "none",
  });
  expect(await provider.getProfile()).not.toHaveProperty("reasoningEffort");
});

test("reports subscription Responses output-limit completion", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "b".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-limit-"));
  directories.push(directory);
  const credentialsPath = join(directory, "profile.enc");
  const nonce = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"),
    nonce,
  );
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

  const provider = new ChatGPTPlanProvider("VibeHarness", credentialsPath, async () => new Response(
    `data: ${JSON.stringify({
      type: "response.incomplete",
      response: {
        incomplete_details: { reason: "max_output_tokens" },
        output: [{ type: "message", role: "assistant" }],
        usage: { input_tokens: 10, output_tokens: 96 },
      },
    })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  ));

  const events = [];
  for await (const event of provider.generate({
    model: "gpt-test",
    maxOutputTokens: 96,
    messages: [{ role: "user", content: "Extract memory." }],
  })) events.push(event);

  expect(events).toContainEqual({ type: "usage", inputTokens: 10, outputTokens: 96 });
  expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "max_tokens" });
});

test("preserves OpenAI model catalog diagnostics from detail bodies and request IDs", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "c".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-models-error-"));
  directories.push(directory);
  const credentialsPath = join(directory, "profile.enc");
  const nonce = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"),
    nonce,
  );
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

  const provider = new ChatGPTPlanProvider("VibeHarness", credentialsPath, async () => Response.json(
    { detail: "Subscription sharing is unavailable." },
    { status: 503, headers: { "x-request-id": "req_model_catalog" } },
  ));

  await expect(provider.listModels()).rejects.toThrow(
    "OpenAI request failed (503): Subscription sharing is unavailable. (request ID: req_model_catalog)",
  );
});

test("keeps the loopback callback response open while the browser receives it", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "d".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-callback-"));
  directories.push(directory);
  let callbackResponse: Response | undefined;
  const provider = new ChatGPTPlanProvider(
    "VibeHarness",
    join(directory, "profile.enc"),
    async () => Response.json({
      access_token: "test-access-token",
      refresh_token: "test-refresh-token",
      expires_in: 3_600,
      scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    }),
    async (authorizationUrl) => {
      const authorization = new URL(authorizationUrl);
      const callback = new URL(authorization.searchParams.get("redirect_uri")!);
      callback.search = new URLSearchParams({
        code: "authorization-code",
        state: authorization.searchParams.get("state")!,
        client_id: "issued-test-client",
      }).toString();
      callbackResponse = await fetch(callback);
    },
  );

  await expect(provider.signIn()).rejects.toThrow(
    "The ChatGPT token response did not include an ID token.",
  );
  expect(callbackResponse?.status).toBe(200);
  expect(await callbackResponse?.text()).toContain("ChatGPT connected");
});

test("reauthorizes a saved ChatGPT account without sending its stale ID token hint", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "e".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-reauth-"));
  directories.push(directory);
  const credentialsPath = join(directory, "openai.enc");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"), nonce);
  const profile = {
    issuer: "https://auth.openai.com",
    subject: "saved-account",
    email: "saved@example.com",
    clientId: "oaiapp_existing-client",
    idToken: "expired-id-token-hint",
    accessToken: "expired-access-token",
    refreshToken: "revoked-refresh-token",
    expiresAt: 0,
    scopes: ["chatgpt.tokens.use.direct"],
    hostId: "urn:uuid:saved-host",
  };
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(profile), "utf8"), cipher.final()]);
  await writeFile(credentialsPath, [
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join("."));
  await writeFile(`${credentialsPath}.host-id`, profile.hostId, "utf8");

  let authorizationUrl: URL | undefined;
  const provider = new ChatGPTPlanProvider(
    "VibeHarness",
    credentialsPath,
    fetch,
    async (url) => {
      authorizationUrl = new URL(url);
      const callback = new URL(authorizationUrl.searchParams.get("redirect_uri")!);
      callback.searchParams.set("state", authorizationUrl.searchParams.get("state")!);
      callback.searchParams.set("error", "access_denied");
      await fetch(callback);
    },
  );

  await expect(provider.signIn()).rejects.toThrow("ChatGPT sign-in failed: access_denied.");
  expect(authorizationUrl?.searchParams.get("client_id")).toBe(profile.clientId);
  expect(authorizationUrl?.searchParams.get("ext_agent_host_id")).toBe(profile.hostId);
  expect(authorizationUrl?.searchParams.has("id_token_hint")).toBe(false);
  expect(authorizationUrl?.searchParams.has("agent_name_hint")).toBe(false);
});

test("does not reuse a revoked refresh token when a fresh authorization omits one", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "f".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-missing-refresh-"));
  directories.push(directory);
  const credentialsPath = join(directory, "openai.enc");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"), nonce);
  const profile = {
    issuer: "https://auth.openai.com",
    subject: "saved-account",
    clientId: "oaiapp_existing-client",
    idToken: "stale-id-token",
    accessToken: "stale-access-token",
    refreshToken: "revoked-refresh-token",
    expiresAt: 0,
    scopes: ["chatgpt.tokens.use.direct"],
    hostId: "urn:uuid:saved-host",
  };
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(profile), "utf8"), cipher.final()]);
  await writeFile(credentialsPath, [
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join("."));
  await writeFile(`${credentialsPath}.host-id`, profile.hostId, "utf8");

  const provider = new ChatGPTPlanProvider(
    "VibeHarness",
    credentialsPath,
    async (input) => {
      if (String(input) !== "https://auth.openai.com/api/accounts/oauth/token") {
        throw new Error(`Unexpected OAuth request: ${String(input)}`);
      }
      return Response.json({
        access_token: "new-access-token",
        expires_in: 3600,
        scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
      });
    },
    async (url) => {
      const authorization = new URL(url);
      const callback = new URL(authorization.searchParams.get("redirect_uri")!);
      callback.search = new URLSearchParams({
        code: "fresh-authorization-code",
        state: authorization.searchParams.get("state")!,
        client_id: profile.clientId,
      }).toString();
      await fetch(callback);
    },
  );

  await expect(provider.signIn()).rejects.toThrow("did not return a new renewable session token");
});

test("clears revoked OAuth credentials and keeps the account disconnected after invalid_grant", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "9".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-invalid-grant-"));
  directories.push(directory);
  const credentialsPath = join(directory, "openai.enc");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"), nonce);
  const profile = {
    issuer: "https://auth.openai.com",
    subject: "saved-account",
    email: "saved@example.com",
    clientId: "oaiapp_existing-client",
    idToken: "stale-id-token",
    accessToken: "stale-access-token",
    refreshToken: "revoked-refresh-token",
    expiresAt: 0,
    scopes: ["chatgpt.tokens.use.direct"],
    hostId: "urn:uuid:saved-host",
  };
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(profile), "utf8"), cipher.final()]);
  await writeFile(credentialsPath, [
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join("."));

  const requests: string[] = [];
  const provider = new ChatGPTPlanProvider("VibeHarness", credentialsPath, async (input) => {
    requests.push(String(input));
    return Response.json({ error: { code: "invalid_grant", message: "refresh token was revoked" } }, { status: 400 });
  });

  await expect(provider.listModels()).rejects.toThrow("expired or revoked. Sign in again");
  expect(requests).toEqual(["https://auth.openai.com/api/accounts/oauth/token"]);
  expect(await provider.getProfile()).toBeUndefined();
});

test("classifies ChatGPT Responses stream rate-limit errors as retryable", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "a".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-stream-error-"));
  directories.push(directory);
  const provider = new ChatGPTPlanProvider("VibeHarness", join(directory, "profile.enc"), async () => new Response(
    `data: ${JSON.stringify({
      type: "response.failed",
      response: { status: "failed", error: { code: "rate_limit_exceeded", message: "Rate limit reached." } },
    })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  ));
  await provider.setApiKey("sk-test");

  let failure: unknown;
  try {
    for await (const _event of provider.generate({ model: "gpt-test", messages: [{ role: "user", content: "hi" }] })) {}
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "rate_limit", status: 429 });
});

test("classifies ChatGPT Responses quota errors without retrying the same account", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "a".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-quota-error-"));
  directories.push(directory);
  const provider = new ChatGPTPlanProvider(
    "VibeHarness",
    join(directory, "profile.enc"),
    async () => Response.json({
      error: { code: "insufficient_quota", message: "The account has no remaining quota." },
    }, { status: 429 }),
  );
  await provider.setApiKey("sk-test");

  let failure: unknown;
  try {
    for await (const _event of provider.generate({ model: "gpt-test", messages: [{ role: "user", content: "hi" }] })) {}
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "quota", status: 429, message: "The account has no remaining quota." });
  expect((failure as ProviderError).retryable).toBe(false);
});

test("reconnects a revoked grant through loopback, verifies identity and reloads models", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "8".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-openai-reconnect-"));
  directories.push(directory);
  const credentialsPath = join(directory, "openai.enc");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.VIBEHARNESS_CREDENTIALS_KEY, "hex"), iv);
  const profile = {
    issuer: "https://auth.openai.com", subject: "saved-account", clientId: "saved-client",
    accessToken: "expired", refreshToken: "revoked", expiresAt: 0,
    scopes: ["chatgpt.tokens.use.direct"], hostId: "urn:uuid:saved-host",
  };
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(profile)), cipher.final()]);
  await writeFile(credentialsPath, [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join("."));
  await writeFile(`${credentialsPath}.host-id`, profile.hostId);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key" };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  let authorization: URL | undefined;
  const requests: string[] = [];
  const provider = new ChatGPTPlanProvider("VibeHarness", credentialsPath, async (input, init) => {
    const url = String(input);
    requests.push(url);
    if (url.endsWith("/oauth/token")) {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("grant_type") === "refresh_token") {
        return Response.json({ error: { code: "invalid_grant" } }, { status: 400 });
      }
      expect(body.get("client_id")).toBe(profile.clientId);
      expect(body.get("code")).toBe("new-code");
      expect(body.get("code_verifier")).toBeTruthy();
      const payload = encode({
        iss: profile.issuer, sub: profile.subject, aud: profile.clientId,
        nonce: authorization?.searchParams.get("nonce"), exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const unsigned = `${encode({ alg: "RS256", kid: "test-key" })}.${payload}`;
      const signature = sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
      return Response.json({
        access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600,
        scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        id_token: `${unsigned}.${signature}`,
      });
    }
    if (url.endsWith("/jwks.json")) return Response.json({ keys: [jwk] });
    if (url.endsWith("/models")) {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer new-access");
      return Response.json({ models: [{ slug: "gpt-test", visibility: "list" }] });
    }
    throw new Error(`Unexpected request ${url}`);
  }, async (url) => {
    authorization = new URL(url);
    const callback = new URL(authorization.searchParams.get("redirect_uri")!);
    callback.search = new URLSearchParams({
      code: "new-code", state: authorization.searchParams.get("state")!, client_id: profile.clientId,
    }).toString();
    expect((await fetch(callback)).status).toBe(200);
  });
  await expect(provider.listModels()).rejects.toThrow("expired or revoked");
  expect(await provider.getProfile()).toBeUndefined();
  expect(await provider.signIn()).toMatchObject({ connected: true, subject: profile.subject });
  expect(await provider.listModels()).toMatchObject([{ id: "gpt-test" }]);
  expect(authorization?.searchParams.get("code_challenge_method")).toBe("S256");
  expect(requests.filter((url) => url.endsWith("/oauth/token"))).toHaveLength(2);
});
