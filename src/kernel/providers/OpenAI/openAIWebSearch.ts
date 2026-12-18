import {
  publicWebUrl,
  webSearchSources,
  type WebSearchOptions,
  type WebSearchResult,
  type WebSearchSource,
} from "../webSearch.js";
import { readSseEvents } from "../Stream/sse.js";

const RESPONSES_ENDPOINT = "https://api.openai.com/v1/responses";

export async function openAIWebSearch(
  accessToken: string,
  model: string,
  query: string,
  options: WebSearchOptions = {},
  fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
  formatInput: (prompt: string) => unknown = (prompt) => prompt,
): Promise<WebSearchResult> {
  const normalizedQuery = query.replace(/\s+/gu, " ").trim();
  if (!normalizedQuery) throw new Error("Web search needs a non-empty query.");
  const prompt = `Perform a web search for the query: ${normalizedQuery}`;
  const response = await fetcher(RESPONSES_ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify({
      model,
      tools: [{ type: "web_search" }],
      include: ["web_search_call.action.sources"],
      input: formatInput(prompt),
      max_output_tokens: 2_048,
      store: false,
      stream: true,
    }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    throw new Error(`OpenAI web search failed (HTTP ${response.status}): ${raw.slice(0, 500)}`);
  }
  if (!response.body) throw new Error("OpenAI web search returned an empty event stream.");
  let payload: unknown;
  let streamError: string | undefined;
  for await (const event of readSseEvents(response.body, {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })) {
    if (event.type === "response.completed" && isRecord(event.response)) {
      payload = event.response;
    } else if (event.type === "response.failed" || event.type === "error") {
      const detail = isRecord(event.response) && isRecord(event.response.error)
        ? event.response.error
        : isRecord(event.error) ? event.error : undefined;
      streamError = typeof detail?.message === "string"
        ? detail.message
        : "OpenAI web search stream failed.";
    }
  }
  if (streamError) throw new Error(streamError);
  if (!payload) throw new Error("OpenAI web search stream ended before completion.");
  const sources = parseOpenAISearch(payload, options.maxResults);
  if (sources.length === 0) throw new Error("OpenAI web search returned no usable sources.");
  const usage = parseOpenAIUsage(payload);
  return { sources, ...(usage === undefined ? {} : { usage }) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOpenAIUsage(value: unknown): WebSearchResult["usage"] {
  const record = asRecord(value);
  const rawUsage = asRecord(record?.usage);
  if (typeof rawUsage?.input_tokens !== "number"
    || !Number.isFinite(rawUsage.input_tokens)
    || typeof rawUsage.output_tokens !== "number"
    || !Number.isFinite(rawUsage.output_tokens)) return undefined;
  const details = asRecord(rawUsage.input_tokens_details);
  const cacheReadTokens = typeof details?.cached_tokens === "number"
    && Number.isFinite(details.cached_tokens)
    ? Math.max(0, details.cached_tokens)
    : 0;
  const cacheWriteTokens = typeof details?.cache_write_tokens === "number"
    && Number.isFinite(details.cache_write_tokens)
    ? Math.max(0, details.cache_write_tokens)
    : 0;
  return {
    inputTokens: Math.max(0, rawUsage.input_tokens - cacheReadTokens - cacheWriteTokens),
    outputTokens: Math.max(0, rawUsage.output_tokens),
    ...(typeof details?.cached_tokens === "number" ? { cacheReadTokens } : {}),
    ...(typeof details?.cache_write_tokens === "number" ? { cacheWriteTokens } : {}),
  };
}

function parseOpenAISearch(
  payload: unknown,
  maxResults?: number,
): WebSearchSource[] {
  const record = asRecord(payload);
  const output = Array.isArray(record?.output) ? record.output : [];
  const sources = new Map<string, WebSearchSource>();
  for (const rawItem of output) {
    const item = asRecord(rawItem);
    if (!item) continue;
    if (item.type === "web_search_call") {
      const action = asRecord(item.action);
      const rawSources = Array.isArray(action?.sources) ? action.sources : [];
      for (const rawSource of rawSources) {
        const source = asRecord(rawSource);
        const url = publicWebUrl(source?.url);
        if (url) sources.set(url, { ...sources.get(url), url });
      }
      continue;
    }
    if (item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const rawContent of item.content) {
      const content = asRecord(rawContent);
      if (!content || content.type !== "output_text" || !Array.isArray(content.annotations)) continue;
      const text = typeof content.text === "string" ? content.text : "";
      for (const rawAnnotation of content.annotations) {
        const annotation = asRecord(rawAnnotation);
        if (!annotation || annotation.type !== "url_citation") continue;
        const url = publicWebUrl(annotation.url);
        if (!url) continue;
        const start = finiteNumber(annotation.start_index);
        const end = finiteNumber(annotation.end_index);
        const snippet = start !== undefined && end !== undefined && end > start
          ? text.slice(Math.max(0, start), Math.min(text.length, end)).trim()
          : "";
        const previous = sources.get(url);
        sources.set(url, {
          url,
          ...optionalText(annotation.title, "title", previous?.title),
          ...optionalText(snippet, "snippet", previous?.snippet),
        });
      }
    }
  }
  return webSearchSources([...sources.values()], maxResults);
}

function optionalText(value: unknown, key: "title" | "snippet", fallback?: string) {
  const text = typeof value === "string" ? value.trim().slice(0, 800) : "";
  const result = text || fallback;
  return result ? { [key]: result } : {};
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
