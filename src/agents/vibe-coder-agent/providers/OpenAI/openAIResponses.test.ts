import { expect, test } from "bun:test";
import { OpenAIResponsesProvider } from "./openAIResponses.js";

test("uses the Responses API for custom providers and returns text, tools, and usage", async () => {
  let capturedUrl = "";
  let capturedHeaders: Headers | undefined;
  let capturedBody: Record<string, unknown> | undefined;
  const capturedBodies: Array<Record<string, unknown>> = [];
  const provider = new OpenAIResponsesProvider({
    id: "custom-test",
    name: "Custom Responses",
    baseUrl: "https://api.example.invalid/v1",
    apiKey: "test-key",
    models: [{ id: "model-a", contextWindow: 64_000, enabled: true }],
  }, async (input, init) => {
    capturedUrl = String(input);
    capturedHeaders = new Headers(init?.headers);
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    capturedBodies.push(capturedBody);
    const events = [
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
          usage: { input_tokens: 12, output_tokens: 5, input_tokens_details: { cached_tokens: 3 } },
        },
      },
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  });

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
    type: "tool_call",
    id: "call-1",
    name: "read",
    arguments: { path: "a.ts" },
  });
  expect(events).toContainEqual({
    type: "usage",
    inputTokens: 12,
    outputTokens: 5,
    cacheReadTokens: 3,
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
});
