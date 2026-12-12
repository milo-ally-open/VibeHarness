import {
  ProviderError,
  type ConversationMessage,
  type ModelEvent,
  type ModelInfo,
  type ModelProvider,
  type ModelRequest,
  type ModelRequestOptions,
} from "@vibeharness/sdk";
import type { ConfiguredProvider, ConfiguredProviderModel } from "./providerSettings.js";

type StreamToolCall = {
  id: string;
  name: string;
  arguments: string;
};

type CompletionChunk = {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  } | null;
  error?: { message?: string };
};

export type OpenAICompatibleFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export class OpenAICompatibleProvider implements ModelProvider {
  readonly id: string;
  readonly #config: ConfiguredProvider;
  readonly #fetch: OpenAICompatibleFetch;

  constructor(config: ConfiguredProvider, fetcher: OpenAICompatibleFetch = fetch) {
    this.id = config.id;
    this.#config = config;
    this.#fetch = fetcher;
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    return this.#config.models
      .filter((model) => model.enabled)
      .map((model) => this.#modelInfo(model));
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    const model = this.#config.models.find((candidate) => candidate.id === modelId && candidate.enabled);
    if (!model) {
      throw new ProviderError("invalid_request", `Model '${modelId}' is not enabled for '${this.#config.name}'.`);
    }
    return this.#modelInfo(model);
  }

  async *generate(request: ModelRequest, options: ModelRequestOptions = {}): AsyncIterable<ModelEvent> {
    const modelId = request.model ?? this.#config.models.find((model) => model.enabled)?.id;
    if (!modelId) throw new ProviderError("invalid_request", "No enabled model is configured.");
    const model = this.#config.models.find((candidate) => candidate.id === modelId && candidate.enabled);
    if (!model) {
      throw new ProviderError("invalid_request", `Model '${modelId}' is not enabled for '${this.#config.name}'.`);
    }

    const response = await this.#fetch(chatCompletionsUrl(this.#config.baseUrl), {
      method: "POST",
      headers: {
        ...(this.#config.apiKey ? { authorization: `Bearer ${this.#config.apiKey}` } : {}),
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: modelId,
        messages: request.messages.map(toChatMessage),
        stream: true,
        stream_options: { include_usage: true },
        ...(request.tools?.length
          ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.jsonSchema,
              },
            })),
          }
          : {}),
      }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });

    if (!response.ok) {
      const detail = await response.text();
      throw providerError(response.status, `${this.#config.name} request failed (${response.status}): ${detail.slice(0, 1_000)}`);
    }
    if (!response.body) {
      throw new ProviderError("network", `${this.#config.name} returned an empty event stream.`);
    }

    const toolCalls = new Map<number, StreamToolCall>();
    let stopReason: string | undefined;
    for await (const data of sseData(response.body)) {
      if (data === "[DONE]") break;
      if (!data) continue;

      const chunk = parseChunk(data, this.#config.name);
      if (chunk.error) {
        throw new ProviderError("unknown", chunk.error.message ?? `${this.#config.name} stream failed.`);
      }
      if (chunk.usage) yield usageEvent(chunk.usage);

      for (const choice of chunk.choices ?? []) {
        const delta = choice.delta;
        if (delta?.content) yield { type: "text_delta", text: delta.content };
        for (const fragment of delta?.tool_calls ?? []) {
          const call = toolCalls.get(fragment.index) ?? { id: "", name: "", arguments: "" };
          if (fragment.id) call.id += fragment.id;
          if (fragment.function?.name) call.name += fragment.function.name;
          if (fragment.function?.arguments) call.arguments += fragment.function.arguments;
          toolCalls.set(fragment.index, call);
        }
        if (choice.finish_reason) stopReason = choice.finish_reason;
      }
    }

    for (const [index, call] of [...toolCalls.entries()].sort(([a], [b]) => a - b)) {
      if (!call.id || !call.name) {
        throw new ProviderError("invalid_request", `${this.#config.name} returned an incomplete tool call.`);
      }
      let argumentsValue: unknown;
      try {
        argumentsValue = JSON.parse(call.arguments || "{}");
      } catch (error) {
        throw new ProviderError("invalid_request", `${this.#config.name} returned invalid tool arguments at index ${index}.`, { cause: error });
      }
      yield { type: "tool_call", id: call.id, name: call.name, arguments: argumentsValue };
    }

    yield {
      type: "done",
      stopReason: stopReason === "tool_calls" ? "tool_use" : "end_turn",
    };
  }

  #modelInfo(model: ConfiguredProviderModel): ModelInfo {
    return {
      id: model.id,
      displayName: model.displayName ?? model.id,
      provider: this.#config.name,
      supportsTools: true,
      contextWindow: model.contextWindow,
    };
  }
}

export function modelsUrl(baseUrl: string): string {
  return endpointUrl(baseUrl, "models");
}

export async function discoverOpenAICompatibleModels(
  baseUrl: string,
  apiKey?: string,
  fetcher: OpenAICompatibleFetch = fetch,
): Promise<Array<{ readonly id: string; readonly displayName: string }>> {
  const response = await fetcher(modelsUrl(baseUrl), {
    headers: {
      accept: "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw providerError(response.status, `Model discovery failed (${response.status}): ${detail}`);
  }

  const value: unknown = await response.json();
  if (typeof value !== "object" || value === null || !("data" in value) || !Array.isArray(value.data)) {
    throw new ProviderError("invalid_request", "The provider returned an invalid models response.");
  }
  const found = new Map<string, string>();
  for (const item of value.data) {
    if (typeof item !== "object" || item === null || !("id" in item) || typeof item.id !== "string") continue;
    const displayName = "name" in item && typeof item.name === "string" ? item.name : item.id;
    found.set(item.id, displayName);
  }
  return [...found].map(([id, displayName]) => ({ id, displayName }));
}

function chatCompletionsUrl(baseUrl: string): string {
  return endpointUrl(baseUrl, "chat/completions");
}

function endpointUrl(baseUrl: string, resource: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith(`/${resource}`)) return trimmed;
  return `${trimmed}/${resource}`;
}

function providerError(status: number, message: string): ProviderError {
  if (status === 401 || status === 403) return new ProviderError("auth", message, { status });
  if (status === 429) return new ProviderError("rate_limit", message, { status });
  if (status === 408 || status === 504) return new ProviderError("timeout", message, { status });
  if (status >= 500) return new ProviderError("network", message, { status });
  return new ProviderError("invalid_request", message, { status });
}

function toChatMessage(message: ConversationMessage): Record<string, unknown> {
  if (message.role === "tool") {
    if (!message.toolCallId) {
      throw new ProviderError("invalid_request", "A tool message is missing its toolCallId.");
    }
    return {
      role: "tool",
      tool_call_id: message.toolCallId,
      ...(message.name === undefined ? {} : { name: message.name }),
      content: message.content,
    };
  }
  if (message.role === "assistant" && message.toolCalls?.length) {
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

function parseChunk(data: string, provider: string): CompletionChunk {
  try {
    return JSON.parse(data) as CompletionChunk;
  } catch (error) {
    throw new ProviderError("invalid_request", `${provider} returned malformed stream data.`, { cause: error });
  }
}

function usageEvent(usage: NonNullable<CompletionChunk["usage"]>): ModelEvent {
  return {
    type: "usage",
    inputTokens: usage.prompt_tokens ?? 0,
    outputTokens: usage.completion_tokens ?? 0,
    ...(usage.prompt_cache_hit_tokens === undefined
      ? {}
      : { cacheReadTokens: usage.prompt_cache_hit_tokens }),
    ...(usage.prompt_cache_miss_tokens === undefined
      ? {}
      : { cacheWriteTokens: usage.prompt_cache_miss_tokens }),
  };
}

async function* sseData(stream: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("data:")) yield line.slice(5).trimStart();
      }
      if (done) break;
    }
    if (buffer.startsWith("data:")) yield buffer.slice(5).trimStart();
  } finally {
    reader.releaseLock();
  }
}
