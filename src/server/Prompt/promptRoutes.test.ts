import { expect, test } from "bun:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ModelEvent, ModelProvider, ModelRequest } from "@vibeharness/model";
import { handlePromptRoutes } from "./promptRoutes.js";

async function requestPrompt(
  provider: ModelProvider,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  let handler!: (request: IncomingMessage, response: ServerResponse) => void;
  const server = createServer((request, response) => handler(request, response));
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") reject(new Error("No test server port."));
      else resolve(address.port);
    });
  });
  handler = (request, response) => {
    void handlePromptRoutes({ request, response, provider })
      .catch((error: unknown) => {
        response.statusCode = 500;
        response.end(JSON.stringify({ error: String(error) }));
      });
  };
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/prompts/polish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      body: await response.json() as Record<string, unknown>,
    };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

function providerFor(events: readonly ModelEvent[], inspect?: (request: ModelRequest) => void): ModelProvider {
  return {
    id: "test",
    async listModels() { return []; },
    async resolveModel() { throw new Error("Unused in prompt route test."); },
    async *generate(request) {
      inspect?.(request);
      yield* events;
    },
  };
}

test("prompt polish preserves the selected model and returns only generated text", async () => {
  let request: ModelRequest | undefined;
  const response = await requestPrompt(providerFor([
    { type: "text_delta", text: "明确说明任务" },
    { type: "done" },
  ], (value) => { request = value; }), {
    text: "帮我修复登录",
    model: "deepseek/flash",
  });

  expect(response).toEqual({ status: 200, body: { text: "明确说明任务" } });
  expect(request).toMatchObject({
    model: "deepseek/flash",
    maxOutputTokens: 2_048,
    messages: [{ role: "user", content: "帮我修复登录" }],
  });
  expect(request?.instructions).toContain("Preserve the original intent");
});

test("prompt polish rejects empty text and caps oversized input", async () => {
  const provider = providerFor([{ type: "text_delta", text: "unused" }]);
  expect((await requestPrompt(provider, { text: "  " })).status).toBe(400);
  expect((await requestPrompt(provider, { text: "x".repeat(12_001) })).status).toBe(413);
});
