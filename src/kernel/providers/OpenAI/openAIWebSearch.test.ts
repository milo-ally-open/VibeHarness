import { expect, test } from "bun:test";
import { openAIWebSearch } from "./openAIWebSearch.js";

test("OpenAI Responses search parses provider sources and URL citations", async () => {
  let requestUrl = "";
  let requestHeaders: Headers | undefined;
  let body: Record<string, unknown> | undefined;
  const output = "A short cited excerpt.";
  const result = await openAIWebSearch("access-token", "gpt-test", "current release", {}, async (input, init) => {
    requestUrl = String(input);
    requestHeaders = new Headers(init?.headers);
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return responseStream({
      type: "response.completed",
      response: {
        output: [
        {
          type: "web_search_call",
          action: { type: "search", sources: [{ url: "https://example.com/a" }] },
        },
        {
          type: "message",
          content: [{
            type: "output_text",
            text: output,
            annotations: [{
              type: "url_citation",
              url: "https://example.com/a",
              title: "Release notes",
              start_index: 0,
              end_index: output.length,
            }],
          }],
        },
        ],
        usage: {
        input_tokens: 120,
        output_tokens: 30,
        input_tokens_details: { cached_tokens: 20 },
        },
      },
    });
  });

  expect(requestUrl).toBe("https://api.openai.com/v1/responses");
  expect(requestHeaders?.get("authorization")).toBe("Bearer access-token");
  expect(body).toMatchObject({
    model: "gpt-test",
    tools: [{ type: "web_search" }],
    include: ["web_search_call.action.sources"],
    input: "Perform a web search for the query: current release",
    store: false,
    stream: true,
  });
  expect(result.sources).toEqual([{
    url: "https://example.com/a",
    title: "Release notes",
    snippet: output,
  }]);
  expect(result.usage).toEqual({
    inputTokens: 100,
    outputTokens: 30,
    cacheReadTokens: 20,
  });
});

test("OpenAI Responses search rejects empty queries and unusable sources", async () => {
  await expect(openAIWebSearch("token", "model", "  ")).rejects.toThrow(/non-empty/);
  await expect(openAIWebSearch("token", "model", "query", {}, async () =>
    responseStream({ type: "response.completed", response: { output: [] } })))
    .rejects.toThrow(/no usable sources/);
  await expect(openAIWebSearch("token", "model", "query", {}, async () =>
    responseStream({ type: "response.failed", response: { error: { message: "provider failure" } } })))
    .rejects.toThrow("provider failure");
});

test("OpenAI Responses search bounds cached token buckets by the inclusive input total", async () => {
  const result = await openAIWebSearch("access-token", "gpt-test", "query", {}, async () =>
    responseStream({
      type: "response.completed",
      response: {
        output: [{ type: "web_search_call", action: { sources: [{ url: "https://example.com/a" }] } }],
        usage: {
          input_tokens: 4,
          output_tokens: 1.5,
          input_tokens_details: { cached_tokens: 9, cache_write_tokens: 8 },
        },
      },
    }));

  expect(result.usage).toEqual({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 4,
    cacheWriteTokens: 0,
  });
});

function responseStream(...events: readonly Record<string, unknown>[]): Response {
  const body = [...events.map((event) => `data: ${JSON.stringify(event)}\n\n`), "data: [DONE]\n\n"].join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
