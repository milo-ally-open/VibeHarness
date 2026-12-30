import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError } from "@vibeharness/sdk";
import { AnthropicProvider } from "./anthropic.js";

const directories: string[] = [];
const previousCredentialsKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;

afterEach(async () => {
  if (previousCredentialsKey === undefined) delete process.env.VIBEHARNESS_CREDENTIALS_KEY;
  else process.env.VIBEHARNESS_CREDENTIALS_KEY = previousCredentialsKey;
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("AnthropicProvider encrypts API key, discovers models with reasoning capabilities, and streams adaptive thinking", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "b".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-anthropic-"));
  directories.push(directory);
  const credentialsPath = join(directory, "anthropic.enc");

  const capturedRequests: Array<{ url: string; headers: Headers; body?: Record<string, unknown> }> = [];
  const provider = new AnthropicProvider({ credentialsPath }, async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    capturedRequests.push({ url, headers, ...(body ? { body } : {}) });

    if (url.endsWith("/v1/models")) {
      return Response.json({
        data: [{ id: "claude-sonnet-5-6", display_name: "Claude Sonnet 5.6" }],
      });
    }

    const sse = [
      {
        type: "message_start",
        message: {
          usage: {
            input_tokens: 12,
            cache_read_input_tokens: 3,
            cache_creation_input_tokens: 2,
          },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Step 1." } },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Done." } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ].map((item) => `data: ${JSON.stringify(item)}\n\n`).join("");
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  });

  const profile = await provider.setApiKey("sk-ant-test-123");
  expect(profile).toMatchObject({ connected: true, authMode: "api_key", hasApiKey: true });

  const models = await provider.listModels();
  expect(models[0]).toMatchObject({
    id: "claude-sonnet-5-6",
    displayName: "Claude Sonnet 5.6",
    recommendedReasoningEffort: "medium",
  });
  expect(models[0]?.reasoningEfforts?.map((x) => x.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);

  const events = [];
  for await (const event of provider.generate({
    model: "claude-sonnet-5-6",
    messages: [{ role: "user", content: "hi" }],
    metadata: { reasoningEffort: "high" },
  })) {
    events.push(event);
  }

  const msgReq = capturedRequests.find((req) => req.url.endsWith("/v1/messages"));
  expect(msgReq?.headers.get("x-api-key")).toBe("sk-ant-test-123");
  expect(msgReq?.body?.output_config).toEqual({ effort: "high" });
  expect(events.some((event) => event.type === "reasoning_delta" && event.text === "Step 1.")).toBe(true);
  expect(events.some((event) => event.type === "text_delta" && event.text === "Done.")).toBe(true);
  expect(events.filter((event) => event.type === "usage")).toEqual([{
    type: "usage",
    inputTokens: 12,
    outputTokens: 5,
    cacheReadTokens: 3,
    cacheWriteTokens: 2,
  }]);

  const cleared = await provider.clearApiKey();
  expect(cleared.connected).toBe(false);
});

test("AnthropicProvider preserves retryable rate-limit errors from SSE", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "b".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-anthropic-stream-error-"));
  directories.push(directory);
  const provider = new AnthropicProvider({ credentialsPath: join(directory, "anthropic.enc") }, async () => new Response(
    `data: ${JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Too many requests." } })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  ));
  await provider.setApiKey("sk-ant-test");

  let failure: unknown;
  try {
    for await (const _event of provider.generate({ model: "claude-sonnet-5-6", messages: [{ role: "user", content: "hi" }] })) {}
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "rate_limit", status: 429 });
});

test("AnthropicProvider ignores invalid token limits and avoids inventing metadata for unknown models", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "b".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-anthropic-model-limits-"));
  directories.push(directory);
  const provider = new AnthropicProvider({ credentialsPath: join(directory, "anthropic.enc") }, async () => Response.json({
    data: [
      { id: "claude-sonnet-5-6", context_window: 0, max_tokens: -1 },
      { id: "claude-custom-model", context_window: 0, max_tokens: -1 },
    ],
  }));
  await provider.setApiKey("sk-ant-test");

  const models = await provider.listModels();
  expect(models.find((model) => model.id === "claude-sonnet-5-6")).toMatchObject({
    contextWindow: 1_000_000,
    maxOutputTokens: 32_000,
  });
  const unknown = models.find((model) => model.id === "claude-custom-model");
  expect(unknown?.contextWindow).toBeUndefined();
  expect(unknown?.maxOutputTokens).toBeUndefined();

  const unlisted = await provider.resolveModel("claude-unlisted-model");
  expect(unlisted).not.toHaveProperty("contextWindow");
  expect(unlisted).not.toHaveProperty("maxOutputTokens");
});
