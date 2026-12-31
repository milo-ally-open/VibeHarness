import { expect, test } from "bun:test";
import { ProviderError } from "@vibeharness/sdk";
import { deepSeekWebSearch } from "./deepSeekSearch.js";

test("DeepSeek search uses the configured key and preserves the original question", async () => {
  let requestUrl = "";
  let requestHeaders: Headers | undefined;
  let requestBody: Record<string, unknown> | undefined;
  const result = await deepSeekWebSearch("test-key", "  release notes ", {
    originalQuestion: "How do I migrate?",
  }, async (input, init) => {
    requestUrl = String(input);
    requestHeaders = new Headers(init?.headers);
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Response.json({ results: [
      { url: "https://example.com/guide", title: "Guide", summary: "Release guide", date: "today" },
      { url: "https://example.com/guide", title: "Duplicate" },
      { url: "javascript:alert(1)", title: "Unsafe" },
    ] });
  });

  expect(requestUrl).toBe("https://api.deepseek.com/v1/tools/search");
  expect(requestHeaders?.get("authorization")).toBe("Bearer test-key");
  expect(requestBody).toEqual({
    query: "release notes",
    count: 8,
    need_content: false,
    ori_question: "How do I migrate?",
  });
  expect(result.sources).toEqual([{
    url: "https://example.com/guide",
    title: "Guide",
    summary: "Release guide",
    publishedAt: "today",
  }]);
});

test("DeepSeek search forwards the bounded result count to its provider endpoint", async () => {
  let requestBody: Record<string, unknown> | undefined;
  await deepSeekWebSearch("test-key", "release notes", { maxResults: 3 }, async (_input, init) => {
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Response.json({ results: [
      { url: "https://example.com/one" },
      { url: "https://example.com/two" },
      { url: "https://example.com/three" },
      { url: "https://example.com/four" },
    ] });
  });

  expect(requestBody?.count).toBe(3);
});

test("DeepSeek search rejects missing credentials and empty queries", async () => {
  await expect(deepSeekWebSearch(undefined, "query")).rejects.toThrow(/API key/);
  await expect(deepSeekWebSearch("key", "  ")).rejects.toThrow(/non-empty/);
  await expect(deepSeekWebSearch("key", "q".repeat(129)))
    .rejects.toThrow(/128 characters or fewer/);
});

test("DeepSeek search preserves insufficient-balance errors as non-retryable quota failures", async () => {
  let failure: unknown;
  try {
    await deepSeekWebSearch("test-key", "release notes", {}, async () => Response.json({ error: {
      message: "Account balance is empty.",
    } }, { status: 402 }));
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(ProviderError);
  expect(failure).toMatchObject({ kind: "quota", status: 402, message: "Account balance is empty." });
  expect((failure as ProviderError).retryable).toBe(false);
});
