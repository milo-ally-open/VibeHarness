import { expect, test } from "bun:test";
import { duckDuckGoSearch, searchWithFallback } from "./webSearch.js";

test("parses bounded DuckDuckGo result links and snippets", async () => {
  let requestedUrl = "";
  const html = [
    '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fshop">Shop &amp; Coffee</a>',
    '<a class="result__snippet">Fresh coffee &amp; pastries</a>',
    '<a class="result__a" href="https://example.net/other">Other</a>',
    '<a class="result__snippet">Second result</a>',
  ].join("");
  const result = await duckDuckGoSearch("coffee shops nearby", { maxResults: 1 }, async (input) => {
    requestedUrl = String(input);
    return new Response(html);
  });

  expect(new URL(requestedUrl).searchParams.get("q")).toBe("coffee shops nearby");
  expect(result.sources).toEqual([{
    url: "https://example.com/shop",
    title: "Shop & Coffee",
    snippet: "Fresh coffee & pastries",
  }]);
});

test("uses DuckDuckGo after native search fails and carries the original query", async () => {
  let fallbackQuery = "";
  let fallbackOptions = {};
  const searched = await searchWithFallback(
    "nearby cafe",
    { maxResults: 4 },
    async () => { throw new Error("native endpoint rejected request"); },
    async (query, options) => {
      fallbackQuery = query;
      fallbackOptions = options;
      return { sources: [{ url: "https://example.org/cafe", title: "Cafe" }] };
    },
  );

  expect(searched.engine).toBe("duckduckgo");
  expect(searched.fallbackReason).toBe("native endpoint rejected request");
  expect(searched.result.sources).toHaveLength(1);
  expect(fallbackQuery).toBe("nearby cafe");
  expect(fallbackOptions).toEqual({ maxResults: 4 });
});

test("does not fall back after cancellation", async () => {
  const controller = new AbortController();
  controller.abort();
  let fallbackCalled = false;
  await expect(searchWithFallback(
    "query",
    { signal: controller.signal },
    async () => { throw new DOMException("Aborted", "AbortError"); },
    async () => {
      fallbackCalled = true;
      return { sources: [] };
    },
  )).rejects.toThrow("Aborted");
  expect(fallbackCalled).toBe(false);
});
