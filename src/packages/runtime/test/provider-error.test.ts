import { describe, expect, it } from "bun:test";
import { ProviderError, classifyProviderError, isContextOverflowError } from "@vibeharness/model";

function withStatus(status: number, message = "request failed"): Error {
  return Object.assign(new Error(message), { status });
}

function abortError(): Error {
  return Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
}

describe("provider error classification", () => {
  it("prefers the adapter's own classification", () => {
    const error = new ProviderError("rate_limit", "slow down", { status: 429 });
    expect(classifyProviderError(error)).toBe("rate_limit");
    expect(error.status).toBe(429);
    expect(error.retryable).toBe(true);
  });

  it("maps HTTP statuses a generic fetch layer would expose", () => {
    expect(classifyProviderError(withStatus(401))).toBe("auth");
    expect(classifyProviderError(withStatus(403))).toBe("auth");
    expect(classifyProviderError(withStatus(429))).toBe("rate_limit");
    expect(classifyProviderError(withStatus(408))).toBe("timeout");
    expect(classifyProviderError(withStatus(500))).toBe("server");
    expect(classifyProviderError(withStatus(503))).toBe("server");
    expect(classifyProviderError(withStatus(504))).toBe("server");
    expect(classifyProviderError(withStatus(422))).toBe("invalid_request");
  });

  it("treats a context-length 400 as overflow, not as a bad request", () => {
    const error = withStatus(400, "This model's maximum context length is 128000 tokens");
    expect(isContextOverflowError(error)).toBe(true);
    expect(classifyProviderError(error)).toBe("overflow");
    expect(isContextOverflowError("prompt is too long: 200000 tokens")).toBe(true);
    expect(isContextOverflowError(new Error("invalid api key"))).toBe(false);
  });

  it("recognizes aborts, timeouts, and transport failures", () => {
    expect(classifyProviderError(abortError())).toBe("aborted");
    expect(classifyProviderError(Object.assign(new Error("gone"), { code: "ABORT_ERR" }))).toBe("aborted");
    expect(classifyProviderError(new Error("request timed out"))).toBe("timeout");
    expect(classifyProviderError(new Error("fetch failed"))).toBe("network");
    expect(classifyProviderError(new Error("ECONNRESET"))).toBe("network");
  });

  it("falls back to unknown rather than guessing", () => {
    expect(classifyProviderError(new Error("something odd"))).toBe("unknown");
    expect(classifyProviderError(undefined)).toBe("unknown");
    expect(classifyProviderError(42)).toBe("unknown");
  });

  it("keeps the original cause attached", () => {
    const cause = new Error("root");
    const error = new ProviderError("network", "wrapped", { cause });
    expect(error.cause).toBe(cause);
    expect(error.retryable).toBe(true);
    expect(new ProviderError("auth", "nope").retryable).toBe(false);
    expect(new ProviderError("quota", "account quota exhausted", { status: 429 }).retryable).toBe(false);
    expect(new ProviderError("invalid_request", "nope").retryable).toBe(false);
  });
});
