import { expect, test } from "bun:test";
import { ProviderError } from "@vibeharness/sdk";
import { OpenAIResponsesProvider, toResponsesInput } from "./openAIResponses.js";

test("exposes the configured output limit as model metadata", async () => {
  const provider = new OpenAIResponsesProvider({
    id: "custom-output-budget",
    name: "Custom output budget",
    baseUrl: "https://api.example.invalid/v1",
    apiFormat: "openai-responses",
    models: [{
      id: "model-a",
      contextWindow: 64_000,
      maxOutputTokens: 12_000,
      enabled: true,
    }],
  });

  expect(await provider.resolveModel("model-a")).toMatchObject({
    contextWindow: 64_000,
    maxOutputTokens: 12_000,
    vision: true,
  });
});

test("respects an explicit text-only custom model capability", async () => {
  const provider = new OpenAIResponsesProvider({
    id: "custom-text", name: "Text", baseUrl: "https://api.example.invalid/v1",
    apiFormat: "openai-responses", models: [{ id: "text", enabled: true, contextWindow: 64_000, vision: false }],
  });
  expect((await provider.resolveModel("text")).vision).toBe(false);
});

test("encodes image attachments only for vision-capable Responses models", () => {
  const message = {
    role: "tool" as const,
    name: "browser_screenshot",
    toolCallId: "screenshot-call",
    content: "Screenshot captured.",
    images: [{ mimeType: "image/png", data: "aGVsbG8=" }],
  };
  const source = {
    model: "vision-model",
    providerId: "custom-test",
    endpoint: "https://api.example.invalid/v1/responses",
  };

  expect(toResponsesInput(message, { ...source, vision: true })).toEqual([{
    type: "function_call_output",
    call_id: "screenshot-call",
    output: [
      { type: "input_text", text: "Screenshot captured." },
      { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
    ],
  }]);
  expect(toResponsesInput(message, source)[0]?.output).toEqual([
    { type: "input_text", text: "Screenshot captured." },
    { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
  ]);
  expect(toResponsesInput(message, { ...source, vision: false })[0]?.output)
    .toBe("Screenshot captured.\n\n[1 image attachment was omitted because this model does not support image input.]");
});

test("uses the Responses API for custom providers and returns text, tools, and usage", async () => {
  let capturedUrl = "";
  let capturedHeaders: Headers | undefined;
  let capturedBody: Record<string, unknown> | undefined;
  const capturedBodies: Array<Record<string, unknown>> = [];
  const provider = new OpenAIResponsesProvider({
    id: "custom-test",
    name: "Custom Responses",
    baseUrl: "https://api.example.invalid/v1",
    apiFormat: "openai-responses",
    apiKey: "test-key",
    models: [{ id: "model-a", contextWindow: 64_000, enabled: true }],
  }, async (input, init) => {
    capturedUrl = String(input);
    capturedHeaders = new Headers(init?.headers);
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    capturedBodies.push(capturedBody);
    const events = [
      { type: "response.reasoning_text.delta", delta: "Provider-private reasoning." },
      { type: "response.reasoning_summary_text.delta", delta: "Inspecting the request." },
      { type: "response.output_text.delta", delta: "Answer." },
      { type: "response.output_item.added", item: { id: "item-1", call_id: "call-1", type: "function_call", name: "read", arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: "item-1", delta: "{\"path\":\"a.ts\"}" },
      { type: "response.output_item.done", item: { id: "item-1", call_id: "call-1", type: "function_call", name: "read" } },
      {
        type: "response.completed",
        response: {
          output: [
            { type: "reasoning", id: "reasoning-1", summary: [{ type: "summary_text", text: "Check the file." }] },
            { type: "function_call", id: "item-1", call_id: "call-1", name: "read", arguments: "{\"path\":\"a.ts\"}" },
          ],
          usage: {
            input_tokens: 32,
            output_tokens: 5,
            input_tokens_details: { cached_tokens: 3, cache_write_tokens: 9 },
          },
        },
      },
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  });

  expect(provider.getCompactionReplayIdentity("model-a"))
    .toBe("custom-test\u0000https://api.example.invalid/v1/responses\u0000model-a");

  const events = [];
  for await (const event of provider.generate({
    model: "model-a",
    instructions: "Follow the task.",
    messages: [{ role: "user", content: "Read a file." }],
    tools: [{ name: "read", description: "Read files.", jsonSchema: { type: "object" } }],
  })) {
    events.push(event);
  }

  expect(capturedUrl).toBe("https://api.example.invalid/v1/responses");
  expect(capturedHeaders?.get("authorization")).toBe("Bearer test-key");
  expect(capturedBody?.store).toBe(false);
  expect(capturedBody?.instructions).toBe("Follow the task.");
  expect(events).toContainEqual({ type: "text_delta", text: "Answer." });
  expect(events).toContainEqual({
    type: "reasoning_delta",
    text: "Inspecting the request.",
  });
  expect(events).not.toContainEqual({
    type: "reasoning_delta",
    text: "Provider-private reasoning.",
  });
  expect(events).toContainEqual({
    type: "tool_call",
    id: "call-1",
    name: "read",
    arguments: { path: "a.ts" },
  });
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
    argumentsDelta: "{\"path\":\"a.ts\"}",
  });
  expect(events).toContainEqual({
    type: "usage",
    inputTokens: 20,
    outputTokens: 5,
    cacheReadTokens: 3,
    cacheWriteTokens: 9,
  });
  const done = events.at(-1);
  expect(done).toMatchObject({
    type: "done",
    stopReason: "tool_use",
    metadata: {
      vibeharnessOpenAIResponses: {
        items: [
          { type: "reasoning", id: "reasoning-1" },
          { type: "function_call", id: "item-1", call_id: "call-1" },
        ],
      },
    },
  });

  for await (const _event of provider.generate({
    model: "model-a",
    messages: [
      { role: "user", content: "Read a file." },
      {
        role: "assistant",
        content: "Answer.",
        toolCalls: [{ id: "call-1", name: "read", arguments: { path: "a.ts" } }],
        ...(done?.type === "done" && done.metadata !== undefined ? { metadata: done.metadata } : {}),
      },
      { role: "tool", name: "read", toolCallId: "call-1", content: "source" },
    ],
  })) {
    // Consume the stream to inspect the preserved provider output items.
  }
  expect(capturedBodies[1]?.input).toEqual([
    { role: "user", content: "Read a file." },
    { type: "reasoning", id: "reasoning-1", summary: [{ type: "summary_text", text: "Check the file." }] },
    { type: "function_call", id: "item-1", call_id: "call-1", name: "read", arguments: "{\"path\":\"a.ts\"}" },
    { type: "function_call_output", call_id: "call-1", output: "source" },
  ]);

  for await (const _event of provider.generate({
    model: "model-a",
    maxOutputTokens: 96,
    messages: [{ role: "user", content: "Name this session." }],
  })) {
    // Consume the bounded Responses request.
  }
  expect(capturedBodies[2]?.max_output_tokens).toBe(96);
});

test("requests configured Responses reasoning summaries and leaves them disabled by default", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const provider = new OpenAIResponsesProvider({
    id: "reasoning-provider",
    name: "Reasoning API",
    baseUrl: "https://api.example.invalid/v1",
    apiFormat: "openai-responses",
    reasoningEffort: "high",
    reasoningSummary: "auto",
    models: [
      {
        id: "reasoning-model",
        contextWindow: 64_000,
        reasoningEffort: "medium",
        reasoningSummary: "concise",
        enabled: true,
      },
      { id: "inherited-model", contextWindow: 64_000, enabled: true },
    ],
  }, async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(`data: ${JSON.stringify({
      type: "response.completed",
      response: { output: [], usage: { input_tokens: 1, output_tokens: 1 } },
    })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  });

  for (const model of ["reasoning-model", "inherited-model"]) {
    for await (const _event of provider.generate({
      model,
      messages: [{ role: "user", content: "Explain briefly." }],
    })) {}
  }
  const providerWithoutReasoning = new OpenAIResponsesProvider({
    id: "plain-provider",
    name: "Plain API",
    baseUrl: "https://api.example.invalid/v1",
    apiFormat: "openai-responses",
    models: [{ id: "plain-model", contextWindow: 64_000, enabled: true }],
  }, async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(`data: ${JSON.stringify({
      type: "response.completed",
      response: { output: [], usage: { input_tokens: 1, output_tokens: 1 } },
    })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  for await (const _event of providerWithoutReasoning.generate({
    model: "plain-model",
    messages: [{ role: "user", content: "Explain briefly." }],
  })) {}

  expect(bodies[0]?.reasoning).toEqual({ effort: "medium", summary: "concise" });
  expect(bodies[1]?.reasoning).toEqual({ effort: "high", summary: "auto" });
  expect(bodies[2]).not.toHaveProperty("reasoning");
});

test("reports Responses output-limit completion instead of treating it as a transport error", async () => {
  const provider = new OpenAIResponsesProvider({
    id: "custom-test",
    name: "Custom Responses",
    baseUrl: "https://api.example.invalid/v1",
    apiFormat: "openai-responses",
    apiKey: "test-key",
    models: [{ id: "model-a", contextWindow: 64_000, enabled: true }],
  }, async () => new Response([
    `data: ${JSON.stringify({ type: "response.output_text.delta", delta: '{"ops":' })}\n\n`,
    `data: ${JSON.stringify({
      type: "response.incomplete",
      response: {
        incomplete_details: { reason: "max_output_tokens" },
        output: [{ type: "message", role: "assistant" }],
        usage: { input_tokens: 10, output_tokens: 96 },
      },
    })}\n\n`,
  ].join(""), { headers: { "content-type": "text/event-stream" } }));

  const events = [];
  for await (const event of provider.generate({
    model: "model-a",
    maxOutputTokens: 96,
    messages: [{ role: "user", content: "Extract memory." }],
  })) events.push(event);

  expect(events).toContainEqual({ type: "usage", inputTokens: 10, outputTokens: 96 });
  expect(events.at(-1)).toMatchObject({
    type: "done",
    stopReason: "max_tokens",
    metadata: { vibeharnessOpenAIResponses: { items: [{ type: "message" }] } },
  });
});

test("uses a stable opaque session cache key only for the official OpenAI endpoint", async () => {
  const keys: Array<string | undefined> = [];
  const official = new OpenAIResponsesProvider({
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    apiFormat: "openai-responses",
    apiKey: "test-key",
    models: [{ id: "model-a", contextWindow: 64_000, enabled: true }],
  }, async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    keys.push(typeof body.prompt_cache_key === "string" ? body.prompt_cache_key : undefined);
    return new Response(`data: ${JSON.stringify({
      type: "response.completed",
      response: { output: [], usage: { input_tokens: 4, output_tokens: 1 } },
    })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  });

  for (const sessionId of ["session-a", "session-a", "session-b"]) {
    for await (const _event of official.generate({
      model: "model-a",
      messages: [{ role: "user", content: "Continue." }],
      metadata: { sessionId },
    })) {}
  }

  const gateway = new OpenAIResponsesProvider({
    id: "openai-compatible",
    name: "OpenAI Compatible",
    baseUrl: "https://gateway.example.invalid/v1",
    apiFormat: "openai-responses",
    models: [{ id: "model-a", contextWindow: 64_000, enabled: true }],
  }, async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    keys.push(typeof body.prompt_cache_key === "string" ? body.prompt_cache_key : undefined);
    return new Response(`data: ${JSON.stringify({
      type: "response.completed",
      response: { output: [], usage: { input_tokens: 4, output_tokens: 1 } },
    })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  for await (const _event of gateway.generate({
    model: "model-a",
    messages: [{ role: "user", content: "Continue." }],
    metadata: { sessionId: "session-a" },
  })) {}

  expect(keys[0]).toBeDefined();
  expect(keys[0]).toBe(keys[1]);
  expect(keys[0]).not.toBe(keys[2]);
  expect(keys[0]).toMatch(/^vh_[a-f0-9]{48}$/);
  expect(keys[3]).toBeUndefined();
});

test("classifies OpenAI Responses stream rate-limit errors as retryable", async () => {
  const provider = new OpenAIResponsesProvider({
    id: "custom-test",
    name: "Custom test",
    baseUrl: "https://api.example.invalid/v1",
    apiFormat: "openai-responses",
    models: [{ id: "model-a", contextWindow: 64_000, enabled: true }],
  }, async () => new Response(
    `data: ${JSON.stringify({
      type: "response.failed",
      response: { status: "failed", error: { code: "rate_limit_exceeded", message: "Rate limit reached." } },
    })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  ));

  let failure: unknown;
  try {
    for await (const _event of provider.generate({ model: "model-a", messages: [{ role: "user", content: "hi" }] })) {}
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "rate_limit", status: 429 });
});

test("classifies OpenAI Responses quota errors without retrying the same account", async () => {
  const provider = new OpenAIResponsesProvider({
    id: "custom-test",
    name: "Custom test",
    baseUrl: "https://api.example.invalid/v1",
    apiFormat: "openai-responses",
    models: [{ id: "model-a", contextWindow: 64_000, enabled: true }],
  }, async () => Response.json({
    error: { code: "insufficient_quota", message: "Billing limit reached." },
  }, { status: 429 }));

  let failure: unknown;
  try {
    for await (const _event of provider.generate({ model: "model-a", messages: [{ role: "user", content: "hi" }] })) {}
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "quota", status: 429, message: "Billing limit reached." });
  expect((failure as ProviderError).retryable).toBe(false);
});
