import {
  WEB_SEARCH_MAX_RESULTS,
  webSearchSources,
  type WebSearchOptions,
  type WebSearchResult,
} from "../webSearch.js";
import { providerResponseError } from "../Stream/providerStreamError.js";

const SEARCH_ENDPOINT = "https://api.deepseek.com/v1/tools/search";

export async function deepSeekWebSearch(
  apiKey: string | undefined,
  query: string,
  options: WebSearchOptions = {},
  fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
): Promise<WebSearchResult> {
  if (!apiKey) throw new Error("DeepSeek web search requires a configured API key.");
  const normalizedQuery = query.replace(/\s+/gu, " ").trim();
  if (!normalizedQuery) throw new Error("Web search needs a non-empty query.");
  if (Array.from(normalizedQuery).length > 128) {
    throw new Error("DeepSeek web search queries must be 128 characters or fewer.");
  }
  const response = await fetcher(SEARCH_ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      query: normalizedQuery,
      count: options.maxResults ?? WEB_SEARCH_MAX_RESULTS,
      need_content: false,
      ...(boundedQuestion(options.originalQuestion) === undefined
        ? {}
        : { ori_question: boundedQuestion(options.originalQuestion) }),
    }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const responseBody = await response.text().catch(() => "");
  let payload: unknown;
  try {
    payload = JSON.parse(responseBody) as unknown;
  } catch {
    payload = undefined;
  }
  if (!response.ok) {
    throw providerResponseError(
      "deepseek",
      response.status,
      responseBody,
      `DeepSeek web search failed (HTTP ${response.status}).`,
    );
  }
  const record = asRecord(payload);
  if (!record) throw new Error("DeepSeek web search returned an invalid response.");
  const sources = webSearchSources(Array.isArray(record.results)
    ? record.results.map((item) => {
        const result = asRecord(item);
        return result ? {
          ...result,
          publishedAt: result.date,
        } : item;
      })
    : [], options.maxResults);
  if (sources.length === 0) throw new Error("DeepSeek web search returned no usable sources.");
  return { sources };
}

function boundedQuestion(question: string | undefined): string | undefined {
  const normalized = question?.replace(/\s+/gu, " ").trim() ?? "";
  return normalized ? Array.from(normalized).slice(0, 128).join("") : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
