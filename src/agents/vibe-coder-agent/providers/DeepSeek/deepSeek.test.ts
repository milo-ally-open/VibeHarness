import { expect, test } from "bun:test";
import { ProviderError } from "@vibeharness/sdk";
import { DeepSeekProvider } from "./deepSeek.js";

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
      { type: "message_start", message: { usage: { input_tokens: 8, cache_read_input_tokens: 2 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "Checking." } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " Done." } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call-1", name: "read", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"path\":\"a.ts\"}" } },
      { type: "content_block_start", index: 2, content_block: { type: "thinking", thinking: "Let me inspect." } },
      { type: "content_block_delta", index: 2, delta: { type: "thinking_delta", thinking: " carefully." } },
      { type: "content_block_delta", index: 2, delta: { type: "signature_delta", signature: "signed-thinking" } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 4 } },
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
  expect(events).toContainEqual({ type: "text_delta", text: " Done." });
  expect(events).toContainEqual({ type: "usage", inputTokens: 8, outputTokens: 0, cacheReadTokens: 2 });
  expect(events).toContainEqual({ type: "usage", inputTokens: 0, outputTokens: 4 });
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
