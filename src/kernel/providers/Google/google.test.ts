import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError } from "@vibeharness/sdk";
import { GoogleProvider } from "./google.js";

const directories: string[] = [];
const previousCredentialsKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;

afterEach(async () => {
  if (previousCredentialsKey === undefined) delete process.env.VIBEHARNESS_CREDENTIALS_KEY;
  else process.env.VIBEHARNESS_CREDENTIALS_KEY = previousCredentialsKey;
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("GoogleProvider stores API key, discovers Gemini models, and streams thinkingLevel + tool calls", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "c".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-google-"));
  directories.push(directory);
  const credentialsPath = join(directory, "google.enc");

  const capturedRequests: Array<{ url: string; headers: Headers; body?: Record<string, unknown> }> = [];
  const provider = new GoogleProvider({ credentialsPath }, async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    capturedRequests.push({ url, headers, ...(body ? { body } : {}) });

    if (url.includes("/models?pageSize=")) {
      return Response.json({
        models: [
          {
            name: "models/gemini-4-neon",
            displayName: "Gemini 4 Neon",
            supportedGenerationMethods: ["generateContent"],
            inputTokenLimit: 2_000_000,
            outputTokenLimit: 65_536,
          },
          {
            name: "models/gemini-3.5-flash",
            displayName: "Gemini 3.5 Flash",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-omni-1.2-flash",
            displayName: "Gemini Omni 1.2 Flash",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-3.5-transcribe",
            displayName: "Gemini 3.5 Transcribe",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-nano-banana-3",
            displayName: "Nano Banana 3",
            supportedGenerationMethods: ["generateContent"],
          },
        ],
      });
    }

    const sse = [
      {
        candidates: [{
          content: { parts: [{ text: "Checking...", thought: true }] },
        }],
      },
      {
        candidates: [{
          content: {
            parts: [
              { text: "Answer." },
              { functionCall: { name: "read", args: { path: "README.md" } }, thoughtSignature: "sig-1" },
            ],
          },
          finishReason: "STOP",
        }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 6, thoughtsTokenCount: 4, cachedContentTokenCount: 5 },
      },
    ].map((item) => `data: ${JSON.stringify(item)}\n\n`).join("");
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  });

  const profile = await provider.setApiKey("AIza-test-key");
  expect(profile).toMatchObject({ connected: true, authMode: "api_key", hasApiKey: true });

  const models = await provider.listModels();
  expect(models[0]).toMatchObject({
    id: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    recommendedReasoningEffort: "medium",
  });
  expect(models[0]?.reasoningEfforts?.map((x) => x.value)).toEqual(["low", "medium", "high", "xhigh"]);

  const events = [];
  for await (const event of provider.generate({
    model: "gemini-4-neon",
    messages: [{ role: "user", content: "hi" }],
    metadata: { reasoningEffort: "xhigh" },
  })) {
    events.push(event);
  }

  const genReq = capturedRequests.find((req) => req.url.includes(":streamGenerateContent"));
  expect(genReq?.headers.get("x-goog-api-key")).toBe("AIza-test-key");
  expect((genReq?.body?.generationConfig as Record<string, unknown>)?.thinkingConfig).toEqual({
    thinkingLevel: "XHIGH",
    includeThoughts: true,
  });
  expect(events.some((event) => event.type === "reasoning_delta" && event.text === "Checking...")).toBe(true);
  expect(events.some((event) => event.type === "text_delta" && event.text === "Answer.")).toBe(true);
  expect(events.some((event) => event.type === "tool_call" && event.name === "read")).toBe(true);
  expect(events.some((event) => event.type === "usage" && event.inputTokens === 15 && event.outputTokens === 10 && event.cacheReadTokens === 5)).toBe(true);
});

test("GoogleProvider classifies structured SSE errors by their HTTP status", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "c".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-google-stream-error-"));
  directories.push(directory);

  for (const scenario of [
    { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded.", kind: "rate_limit" },
    {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: "Daily quota exceeded.",
      details: [{
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel" }],
      }],
      kind: "quota",
    },
    { code: 503, status: "UNAVAILABLE", message: "Service temporarily unavailable.", kind: "server" },
    { code: 400, status: "INVALID_ARGUMENT", message: "Prompt is invalid.", kind: "invalid_request" },
  ] as const) {
    const provider = new GoogleProvider({ credentialsPath: join(directory, `${scenario.code}.enc`) }, async () => new Response(
      `data: ${JSON.stringify({ error: scenario })}\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    ));
    await provider.setApiKey("AIza-test-key");

    let failure: unknown;
    try {
      for await (const _event of provider.generate({
        model: "gemini-4-neon",
        messages: [{ role: "user", content: "hi" }],
      })) {
        // Stream errors should be surfaced before any model events.
      }
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure).toMatchObject({ kind: scenario.kind, status: scenario.code });
    expect((failure as ProviderError).retryable).toBe(scenario.kind === "rate_limit");
  }
});

test("GoogleProvider classifies HTTP daily quota details as non-retryable", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "c".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-google-http-quota-"));
  directories.push(directory);
  const provider = new GoogleProvider({ credentialsPath: join(directory, "google.enc") }, async () => Response.json({
    error: {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: "Quota exceeded.",
      details: [{
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel" }],
      }],
    },
  }, { status: 429 }));
  await provider.setApiKey("AIza-test-key");

  let failure: unknown;
  try {
    for await (const _event of provider.generate({
      model: "gemini-4-neon",
      messages: [{ role: "user", content: "hi" }],
    })) {
      // The HTTP quota response should fail before an event stream is opened.
    }
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "quota", status: 429 });
  expect((failure as ProviderError).retryable).toBe(false);
  expect((failure as Error).message).toContain("model=gemini-4-neon");
});

test("GoogleProvider ignores invalid API token limits and uses curated model metadata", async () => {
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "c".repeat(64);
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-google-model-limits-"));
  directories.push(directory);
  const provider = new GoogleProvider({ credentialsPath: join(directory, "google.enc") }, async () => Response.json({
    models: [{
      name: "models/gemini-4-neon",
      displayName: "Gemini 4 Neon",
      supportedGenerationMethods: ["generateContent"],
      inputTokenLimit: 0,
      outputTokenLimit: -1,
    }],
  }));
  await provider.setApiKey("AIza-test-key");

  await expect(provider.resolveModel("gemini-4-neon")).resolves.toMatchObject({
    contextWindow: 2_000_000,
    maxOutputTokens: 65_536,
  });
  const unknown = await provider.resolveModel("gemini-unlisted-model");
  expect(unknown).not.toHaveProperty("contextWindow");
  expect(unknown).not.toHaveProperty("maxOutputTokens");
});
