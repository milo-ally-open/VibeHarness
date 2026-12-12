import { expect, test } from "bun:test";
import {
  OpenAICompatibleProvider,
  discoverOpenAICompatibleModels,
  type OpenAICompatibleFetch,
} from "./OpenAICompatible.js";
import type { ConfiguredProvider } from "./ProviderSettings.js";

const profile: ConfiguredProvider = {
  id: "custom-example",
  name: "Example API",
  baseUrl: "https://api.example.invalid/v1",
  apiKey: "test-secret",
  models: [{ id: "example-model", contextWindow: 64_000, enabled: true }],
};

test("OpenAI-compatible provider streams text, usage, and tool calls", async () => {
  let requestedUrl = "";
  let authorization = "";
  let requestBody: Record<string, unknown> = {};
  const fetcher: OpenAICompatibleFetch = async (input, init) => {
    requestedUrl = String(input);
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response([
      `data: ${JSON.stringify({ choices: [{ delta: { content: "hello" } }] })}\n\n`,
      `data: ${JSON.stringify({
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: "call-1",
              function: {
                name: "calculate",
                arguments: JSON.stringify({ value: 2 }),
              },
            }],
          },
        }],
      })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls", delta: {} }] })}\n\n`,
      `data: ${JSON.stringify({ usage: { prompt_tokens: 12, completion_tokens: 3 } })}\n\n`,
      "data: [DONE]\n\n",
    ].join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const provider = new OpenAICompatibleProvider(profile, fetcher);
  const events = [];
  for await (const event of provider.generate({
    model: "example-model",
    messages: [{ role: "user", content: "run a calculation" }],
    tools: [{
      name: "calculate",
      description: "Calculate a value.",
      jsonSchema: { type: "object", properties: { value: { type: "number" } } },
    }],
  })) {
    events.push(event);
  }

  expect(requestedUrl).toBe("https://api.example.invalid/v1/chat/completions");
  expect(authorization).toBe("Bearer test-secret");
  expect(requestBody.model).toBe("example-model");
  expect(events).toContainEqual({ type: "text_delta", text: "hello" });
  expect(events).toContainEqual({ type: "usage", inputTokens: 12, outputTokens: 3 });
  expect(events).toContainEqual({
    type: "tool_call",
    id: "call-1",
    name: "calculate",
    arguments: { value: 2 },
  });
  expect(events.at(-1)).toEqual({ type: "done", stopReason: "tool_use" });
});

test("model discovery uses the provider model catalog and validates its response", async () => {
  let requestedUrl = "";
  const fetcher: OpenAICompatibleFetch = async (input) => {
    requestedUrl = String(input);
    return Response.json({ data: [{ id: "model-a" }, { id: "model-b", name: "Model B" }] });
  };
  const models = await discoverOpenAICompatibleModels(profile.baseUrl, "test-secret", fetcher);

  expect(requestedUrl).toBe("https://api.example.invalid/v1/models");
  expect(models).toEqual([
    { id: "model-a", displayName: "model-a" },
    { id: "model-b", displayName: "Model B" },
  ]);
});
