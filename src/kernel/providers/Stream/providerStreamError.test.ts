import { expect, test } from "bun:test";
import { ProviderError } from "@vibeharness/sdk";
import { providerStreamError } from "./providerStreamError.js";

test("normalizes Google, Anthropic, and OpenAI stream error envelopes", () => {
  const cases = [
    ["google", { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded." }, "rate_limit", 429],
    ["google", { status: "UNAVAILABLE", message: "Try again later." }, "server", 503],
    ["anthropic", { type: "rate_limit_error", message: "Too many requests." }, "rate_limit", 429],
    ["anthropic", { type: "overloaded_error", message: "Service overloaded." }, "server", 529],
    ["openai", { code: "rate_limit_exceeded", message: "Rate limit reached." }, "rate_limit", 429],
    ["openai", { code: "context_length_exceeded", message: "Input exceeds the context window." }, "overflow", 400],
  ] as const;

  for (const [source, envelope, kind, status] of cases) {
    const error = providerStreamError(source, envelope, "Stream failed.");
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind, status });
    if (kind === "rate_limit") expect(error.retryable).toBe(true);
  }
});

test("keeps unrecognized stream errors non-retryable without inventing an HTTP status", () => {
  expect(providerStreamError("google", { message: "Unknown provider failure." }, "Stream failed."))
    .toMatchObject({ kind: "unknown", status: undefined });
});
