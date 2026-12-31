import { expect, test } from "bun:test";
import { ProviderError } from "@vibeharness/sdk";
import { providerResponseError, providerStreamError } from "./providerStreamError.js";

test("normalizes Google, Anthropic, OpenAI, and DeepSeek stream error envelopes", () => {
  const cases = [
    ["google", { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded." }, "rate_limit", 429],
    ["google", { status: "UNAVAILABLE", message: "Try again later." }, "server", 503],
    ["anthropic", { type: "rate_limit_error", message: "Too many requests." }, "rate_limit", 429],
    ["anthropic", { type: "overloaded_error", message: "Service overloaded." }, "server", 529],
    ["openai", { code: "rate_limit_exceeded", message: "Rate limit reached." }, "rate_limit", 429],
    ["openai", { code: "insufficient_quota", message: "Your account has no remaining quota." }, "quota", 429],
    ["openai", { code: "context_length_exceeded", message: "Input exceeds the context window." }, "overflow", 400],
    ["deepseek", { type: "rate_limit_error", message: "Too many requests." }, "rate_limit", 429],
  ] as const;

  for (const [source, envelope, kind, status] of cases) {
    const error = providerStreamError(source, envelope, "Stream failed.");
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind, status });
    expect(error.retryable).toBe(kind === "rate_limit");
  }
});

test("preserves OpenAI insufficient-quota codes in HTTP error responses", () => {
  const error = providerResponseError(
    "openai",
    429,
    JSON.stringify({ error: { code: "insufficient_quota", message: "Billing limit reached." } }),
    "OpenAI request failed.",
  );
  expect(error).toMatchObject({ kind: "quota", status: 429, message: "Billing limit reached." });
  expect(error.retryable).toBe(false);
});

test("classifies explicit Google daily request quotas as non-retryable while preserving transient limits", () => {
  const dailyQuotaFailure = {
    "@type": "type.googleapis.com/google.rpc.QuotaFailure",
    violations: [{
      quotaId: "GenerateRequestsPerDayPerProjectPerModel",
      quotaMetric: "generativelanguage.googleapis.com/generate_content_requests",
    }],
  };
  const daily = providerStreamError("google", {
    code: 429,
    status: "RESOURCE_EXHAUSTED",
    message: "Quota exceeded.",
    details: [dailyQuotaFailure],
  }, "Google Gemini stream failed.");
  expect(daily).toMatchObject({ kind: "quota", status: 429 });
  expect(daily.retryable).toBe(false);

  const perMinute = providerResponseError(
    "google",
    429,
    JSON.stringify({ error: {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: "Quota exceeded.",
      details: [{
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel" }],
      }],
    } }),
    "Google Gemini request failed.",
  );
  expect(perMinute).toMatchObject({ kind: "rate_limit", status: 429 });
  expect(perMinute.retryable).toBe(true);

  const unspecified = providerStreamError("google", {
    code: 429,
    status: "RESOURCE_EXHAUSTED",
    message: "Resource exhausted.",
    details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ description: "Daily limit exceeded." }] }],
  }, "Google Gemini stream failed.");
  expect(unspecified).toMatchObject({ kind: "rate_limit", status: 429 });
  expect(unspecified.retryable).toBe(true);
});

test("classifies DeepSeek insufficient balance as a non-retryable quota error", () => {
  const error = providerResponseError(
    "deepseek",
    402,
    JSON.stringify({ error: { message: "Account balance is empty." } }),
    "DeepSeek request failed (402).",
  );
  expect(error).toMatchObject({ kind: "quota", status: 402, message: "Account balance is empty." });
  expect(error.retryable).toBe(false);
});

test("preserves bounded plain-text and string-error HTTP diagnostics with request IDs", () => {
  const plainText = providerResponseError(
    "openai",
    502,
    "  upstream gateway maintenance ticket 431  ",
    "OpenAI request failed (502).",
    "req-plain-431",
  );
  expect(plainText.message).toBe("OpenAI request failed (502). upstream gateway maintenance ticket 431 (request ID: req-plain-431)");

  const stringError = providerResponseError(
    "openai",
    502,
    JSON.stringify({ error: "maintenance ticket 432" }),
    "OpenAI request failed (502).",
  );
  expect(stringError.message).toBe("OpenAI request failed (502). maintenance ticket 432");

  const oversized = providerResponseError("openai", 502, "x".repeat(2_000), "OpenAI request failed (502).");
  expect(oversized.message.length).toBeLessThan(1_100);
});

test("keeps unrecognized stream errors non-retryable without inventing an HTTP status", () => {
  expect(providerStreamError("google", { message: "Unknown provider failure." }, "Stream failed."))
    .toMatchObject({ kind: "unknown", status: undefined });
});
