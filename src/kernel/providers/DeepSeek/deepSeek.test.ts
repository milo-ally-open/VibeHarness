import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { ProviderError } from "@vibeharness/sdk";
import { DeepSeekProvider, discoverAnthropicMessagesModels } from "./deepSeek.js";

test("discovers Anthropic Messages model IDs from a configurable endpoint", async () => {
  let requestedUrl = "";
  let requestedHeaders: HeadersInit | undefined;
  const models = await discoverAnthropicMessagesModels("https://api.example.test/anthropic", "secret", async (input, init) => {
    requestedUrl = String(input);
    requestedHeaders = init?.headers;
    return Response.json({ data: [{ id: "model-1", display_name: "Model One" }] });
  });

  expect(requestedUrl).toBe("https://api.example.test/anthropic/v1/models");
  expect(new Headers(requestedHeaders).get("x-api-key")).toBe("secret");
  expect(models).toEqual([{ id: "model-1", displayName: "Model One" }]);
});

test("provides a context window for every discovered DeepSeek model", async () => {
  const provider = new DeepSeekProvider({
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
  }, async () => Response.json({ data: [
    { id: "deepseek-flash" },
    { id: "deepseek-v4-pro", context_window: 64_000 },
  ] }));

  expect(await provider.listModels()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "deepseek-flash", contextWindow: 128_000 }),
    expect.objectContaining({ id: "deepseek-v4-pro", contextWindow: 64_000 }),
  ]));
});

test("sends tool image attachments as Messages image blocks for vision models", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  const provider = new DeepSeekProvider({
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
  }, async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response([
      `data: ${JSON.stringify({ type: "message_start", message: { usage: {} } })}\n\n`,
      `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} })}\n\n`,
      `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
    ].join(""), { headers: { "content-type": "text/event-stream" } });
  });

  for await (const _event of provider.generate({
    model: "deepseek-flash",
    messages: [{
      role: "tool",
      name: "browser_screenshot",
      toolCallId: "screenshot-call",
      content: "Screenshot captured.",
      images: [{ mimeType: "image/png", data: "aGVsbG8=" }],
    }],
  })) {
    // Consume the request to inspect the provider message blocks.
  }

  const messages = capturedBody?.messages as Array<Record<string, unknown>>;
  const content = messages?.[0]?.content as Array<Record<string, unknown>>;
  expect(content[0]).toMatchObject({ type: "tool_result", tool_use_id: "screenshot-call" });
  expect(content[0]?.content).toEqual([
    { type: "text", text: "Screenshot captured." },
    {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" },
    },
  ]);
});

test("detects image input support for DeepSeek Flash and permits an explicit override", async () => {
  const flash = new DeepSeekProvider({ model: "deepseek-flash" });
  const pro = new DeepSeekProvider({ model: "deepseek-v4-pro" });
  const forcedVision = new DeepSeekProvider({
    model: "deepseek-v4-pro",
    supportsVision: true,
  });
  const forcedTextOnly = new DeepSeekProvider({
    model: "deepseek-flash",
    supportsVision: false,
  });

  expect((await flash.resolveModel("deepseek-flash")).vision).toBe(true);
  expect((await flash.resolveModel("deepseek-flash")).maxOutputTokens).toBe(8_192);
  expect((await pro.resolveModel("deepseek-v4-pro")).vision).toBe(false);
  expect((await forcedVision.resolveModel("deepseek-v4-pro")).vision).toBe(true);
  expect((await forcedTextOnly.resolveModel("deepseek-flash")).vision).toBe(false);
});

test("advertises vision support for every discovered model using the generation rules", async () => {
  const requestBodies: Array<Record<string, unknown>> = [];
  const provider = new DeepSeekProvider({
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
  }, async (_input, init) => {
    if (typeof init?.body !== "string") {
      return Response.json({ data: [
        { id: "deepseek-flash" },
        { id: "deepseek-v4-pro" },
        { id: "deepseek-v4-flash-vision-exp" },
      ] });
    }
    requestBodies.push(JSON.parse(init.body) as Record<string, unknown>);
    return new Response([
      `data: ${JSON.stringify({ type: "message_start", message: { usage: {} } })}\n\n`,
      `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} })}\n\n`,
      `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
    ].join(""), { headers: { "content-type": "text/event-stream" } });
  });

  const models = await provider.listModels();
  expect(models.map(({ id, vision }) => [id, vision])).toEqual([
    ["deepseek-flash", true],
    ["deepseek-v4-pro", false],
    ["deepseek-v4-flash-vision-exp", true],
  ]);

  for await (const _event of provider.generate({
    model: "deepseek-v4-flash-vision-exp",
    messages: [{
      role: "user",
      content: "Describe this image.",
      images: [{ mimeType: "image/png", data: "aGVsbG8=" }],
    }],
  })) {
    // Consume the stream to inspect how this non-selected catalog model receives images.
  }

  const messages = requestBodies[0]?.messages as Array<Record<string, unknown>>;
  expect(messages?.[0]?.content).toEqual([
    { type: "text", text: "Describe this image." },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" } },
  ]);
});

test("sends the Anthropic Messages protocol and reconstructs message and tool events", async () => {
  let capturedUrl = "";
  let capturedHeaders: Headers | undefined;
  let capturedBody: Record<string, unknown> | undefined;
  const capturedBodies: Array<Record<string, unknown>> = [];
  const provider = new DeepSeekProvider({
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
  }, async (input, init) => {
    capturedUrl = String(input);
    capturedHeaders = new Headers(init?.headers);
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    capturedBodies.push(capturedBody);
    const events = [
      { type: "message_start", message: { usage: { input_tokens: 99, cache_read_input_tokens: 40 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "Checking." } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " Done." } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call-1", name: "read", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"path\":\"a.ts\"}" } },
      { type: "content_block_start", index: 2, content_block: { type: "thinking", thinking: "Let me inspect." } },
      { type: "content_block_delta", index: 2, delta: { type: "thinking_delta", thinking: " carefully." } },
      { type: "content_block_delta", index: 2, delta: { type: "signature_delta", signature: "signed-thinking" } },
      { type: "content_block_stop", index: 1 },
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: {
          input_tokens: 8,
          output_tokens: 4,
          cache_read_input_tokens: 2,
          cache_creation_input_tokens: 0,
        },
      },
      { type: "message_stop" },
    ];
    const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });

  const events = [];
  for await (const event of provider.generate({
    model: "deepseek-flash",
    instructions: "Follow the task.",
    messages: [
      { role: "user", content: "Read a file." },
      {
        role: "assistant",
        content: "I will read it.",
        toolCalls: [{ id: "call-0", name: "read", arguments: { path: "a.ts" } }],
      },
      { role: "tool", name: "read", toolCallId: "call-0", content: "source" },
    ],
    tools: [{ name: "read", description: "Read a file.", jsonSchema: { type: "object" } }],
  })) {
    events.push(event);
  }

  expect(capturedUrl).toBe("https://api.deepseek.com/anthropic/v1/messages");
  expect(capturedHeaders?.get("x-api-key")).toBe("test-key");
  expect(capturedBody?.system).toBe("Follow the task.");
  expect(capturedBody?.max_tokens).toBe(8_192);
  expect(capturedBody?.messages).toEqual([
    { role: "user", content: "Read a file." },
    {
      role: "assistant",
      content: [
        { type: "text", text: "I will read it." },
        { type: "tool_use", id: "call-0", name: "read", input: { path: "a.ts" } },
      ],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "call-0", content: "source" }],
    },
  ]);
  expect(events).toContainEqual({ type: "tool_call", id: "call-1", name: "read", arguments: { path: "a.ts" } });
  expect(events).toContainEqual({
    type: "tool_call_ready",
    id: "call-1",
    name: "read",
    arguments: { path: "a.ts" },
  });
  expect(events.findIndex((event) => event.type === "tool_call_ready"))
    .toBeLessThan(events.findIndex((event) => event.type === "tool_call"));
  expect(events).toContainEqual({
    type: "tool_call_delta",
    id: "call-1",
    name: "read",
    argumentsDelta: "",
  });
  expect(events).toContainEqual({
    type: "tool_call_delta",
    id: "call-1",
    name: "read",
    argumentsDelta: "{\"path\":\"a.ts\"}",
  });
  expect(events).toContainEqual({ type: "text_delta", text: " Done." });
  expect(events).toContainEqual({ type: "reasoning_delta", text: " carefully." });
  expect(events.filter((event) => event.type === "usage")).toEqual([{
    type: "usage",
    inputTokens: 8,
    outputTokens: 4,
    cacheReadTokens: 2,
    cacheWriteTokens: 0,
  }]);
  const done = events.at(-1);
  expect(done).toMatchObject({
    type: "done",
    stopReason: "tool_use",
    metadata: {
      vibeharnessDeepSeekMessages: {
        blocks: [
          { type: "text", text: "Checking. Done." },
          { type: "tool_use", id: "call-1", name: "read", input: { path: "a.ts" } },
          { type: "thinking", thinking: "Let me inspect. carefully.", signature: "signed-thinking" },
        ],
      },
    },
  });

  for await (const _event of provider.generate({
    model: "deepseek-flash",
    messages: [
      { role: "user", content: "Read a file." },
      {
        role: "assistant",
        content: "Checking. Done.",
        toolCalls: [{ id: "call-1", name: "read", arguments: { path: "a.ts" } }],
        ...(done?.type === "done" && done.metadata !== undefined ? { metadata: done.metadata } : {}),
      },
      { role: "tool", name: "read", toolCallId: "call-1", content: "source" },
    ],
  })) {
    // Consume the stream to inspect the next request's preserved thinking blocks.
  }

  expect((capturedBodies[1]?.messages as Array<Record<string, unknown>>)[1]?.content).toEqual([
    { type: "text", text: "Checking. Done." },
    { type: "tool_use", id: "call-1", name: "read", input: { path: "a.ts" } },
    { type: "thinking", thinking: "Let me inspect. carefully.", signature: "signed-thinking" },
  ]);

  for await (const _event of provider.generate({
    model: "deepseek-flash",
    maxOutputTokens: 96,
    messages: [{ role: "user", content: "Name this session." }],
  })) {
    // Consume the bounded request to inspect its Messages payload.
  }
  expect(capturedBodies[2]?.max_tokens).toBe(96);
});

test("preserves Messages output-limit completion for bounded utility requests", async () => {
  const provider = new DeepSeekProvider({
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
  }, async () => new Response([
    `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "max_tokens" } })}\n\n`,
    `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
  ].join(""), { headers: { "content-type": "text/event-stream" } }));

  const events = [];
  for await (const event of provider.generate({
    model: "deepseek-flash",
    maxOutputTokens: 2_500,
    messages: [{ role: "user", content: "Extract memory." }],
  })) events.push(event);

  expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "max_tokens" });
});

test("classifies Messages context overflow so runtime compaction can recover", async () => {
  const provider = new DeepSeekProvider({
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
  }, async () => new Response(
    JSON.stringify({ error: { message: "The input exceeds the model context window." } }),
    { status: 400 },
  ));

  let failure: unknown;
  try {
    for await (const _event of provider.generate({
      model: "deepseek-flash",
      messages: [{ role: "user", content: "Large history." }],
    })) {
      // Consume the stream to exercise the provider request boundary.
    }
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "overflow", status: 400 });
});

test("skips empty messages and omits unsupported image-only turns without sending empty content", async () => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const provider = new DeepSeekProvider({
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-chat",
    supportsVision: false,
  }, async (_input, init) => {
    capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response([
      `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" } })}\n\n`,
      `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
    ].join(""), { headers: { "content-type": "text/event-stream" } });
  });

  for await (const _event of provider.generate({
    model: "deepseek-chat",
    messages: [
      { role: "user", content: "", images: [{ mimeType: "image/png", data: "Zm9v" }] },
      { role: "assistant", content: "   " },
      { role: "user", content: "Can you use the browser?" },
    ],
  })) {
    // Drain stream.
  }

  expect(capturedBodies[0]?.messages).toEqual([
    { role: "user", content: "[1 image attachment was omitted because this model does not support image input.]" },
    { role: "user", content: "Can you use the browser?" },
  ]);
});

test("isolated messages providers never use the built-in DeepSeek credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vh-deepseek-isolated-"));
  const credentialsPath = join(dir, "deepseek.enc");
  const previousKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;
  const previousApiKey = process.env.DEEPSEEK_API_KEY;
  try {
    process.env.VIBEHARNESS_CREDENTIALS_KEY = "a".repeat(64);
    process.env.DEEPSEEK_API_KEY = "builtin-env-key";
    const builtin = new DeepSeekProvider({ credentialsPath });
    await builtin.setApiKey("builtin-stored-key");
    const headers: Headers[] = [];
    const isolated = new DeepSeekProvider({
      baseUrl: "https://api.example.invalid", model: "custom-model", credentialsPath,
      apiKey: "custom-key", useStoredProfile: false,
    }, async (_input, init) => {
      headers.push(new Headers(init?.headers));
      return new Response(`data: ${JSON.stringify({ type: "message_stop" })}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    for await (const _event of isolated.generate({ model: "custom-model", messages: [] })) {
      // Drain stream.
    }
    expect(headers[0]?.get("x-api-key")).toBe("custom-key");
    const noKey = new DeepSeekProvider({
      baseUrl: "https://api.example.invalid", model: "custom-model", credentialsPath, useStoredProfile: false,
    }, async (_input, init) => {
      headers.push(new Headers(init?.headers));
      return new Response(`data: ${JSON.stringify({ type: "message_stop" })}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    for await (const _event of noKey.generate({ model: "custom-model", messages: [] })) {
      // Drain stream.
    }
    expect(headers[1]?.get("x-api-key")).toBeNull();
  } finally {
    if (previousKey === undefined) delete process.env.VIBEHARNESS_CREDENTIALS_KEY;
    else process.env.VIBEHARNESS_CREDENTIALS_KEY = previousKey;
    if (previousApiKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previousApiKey;
    await rm(dir, { recursive: true, force: true });
  }
});

test("updateReasoningSettings refuses to overwrite an unreadable DeepSeek credential file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vh-deepseek-cred-"));
  const credentialsPath = join(dir, "deepseek.enc");
  const previousKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;
  try {
    process.env.VIBEHARNESS_CREDENTIALS_KEY = "a".repeat(64);
    const providerA = new DeepSeekProvider({
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      credentialsPath,
    });
    await providerA.setApiKey("sk-deepseek-secret");
    const savedEnvelope = await readFile(credentialsPath, "utf8");

    process.env.VIBEHARNESS_CREDENTIALS_KEY = "b".repeat(64);
    const providerB = new DeepSeekProvider({
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      credentialsPath,
    });
    await expect(providerB.updateReasoningSettings({ reasoningEffort: "high" })).rejects.toThrow();
    expect(await readFile(credentialsPath, "utf8")).toBe(savedEnvelope);
  } finally {
    if (previousKey === undefined) delete process.env.VIBEHARNESS_CREDENTIALS_KEY;
    else process.env.VIBEHARNESS_CREDENTIALS_KEY = previousKey;
    await rm(dir, { recursive: true, force: true });
  }
});

test("classifies DeepSeek Messages rate-limit SSE errors as retryable", async () => {
  const provider = new DeepSeekProvider({
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
  }, async () => new Response(
    `data: ${JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Too many requests." } })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  ));

  let failure: unknown;
  try {
    for await (const _event of provider.generate({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] })) {}
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "rate_limit", status: 429 });
});

test("classifies DeepSeek Messages insufficient balance HTTP errors as quota", async () => {
  const provider = new DeepSeekProvider({
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
  }, async () => Response.json({ error: {
    message: "Account balance is empty.",
  } }, { status: 402 }));

  let failure: unknown;
  try {
    for await (const _event of provider.generate({
      model: "deepseek-flash",
      messages: [{ role: "user", content: "hi" }],
    })) {}
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "quota", status: 402, message: "Account balance is empty." });
  expect((failure as ProviderError).retryable).toBe(false);
});
