import {
  createServiceToken,
  definePlugin,
  ProviderError,
  type ConversationMessage,
  type ModelEvent,
  type ModelInfo,
  type ModelProvider,
  type ModelRequest,
  type ModelRequestOptions,
  type ServiceToken,
} from "@vibeharness/sdk";
import { z } from "zod";

const configSchema = z.object({
  apiKey: z.string().min(1).optional(),
  baseUrl: z.string().url().default("https://api.deepseek.com"),
  model: z.string().min(1).default("deepseek-flash"),
}).default({
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-flash",
});

type DeepSeekConfig = z.infer<typeof configSchema>;

export interface DeepSeekModelProvider extends ModelProvider {
  readonly model: string;
}

export const DeepSeekModelToken: ServiceToken<DeepSeekModelProvider> = createServiceToken(
  "vibeharness.agent.model.deepseek",
);

interface StreamToolCall {
  id: string;
  name: string;
  arguments: string;
}

interface ChatCompletionChunk {
  readonly choices?: readonly {
    readonly delta?: {
      readonly content?: string | null;
      readonly tool_calls?: readonly {
        readonly index: number;
        readonly id?: string;
        readonly function?: { readonly name?: string; readonly arguments?: string };
      }[];
    };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly prompt_cache_hit_tokens?: number;
    readonly prompt_cache_miss_tokens?: number;
  } | null;
  readonly error?: { readonly message?: string };
}

function providerError(status: number, message: string): ProviderError {
  if (status === 401 || status === 403) return new ProviderError("auth", message, { status });
  if (status === 429) return new ProviderError("rate_limit", message, { status });
  if (status === 408 || status === 504) return new ProviderError("timeout", message, { status });
  if (status >= 500) return new ProviderError("network", message, { status });
  return new ProviderError("invalid_request", message, { status });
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

class DeepSeekProvider implements DeepSeekModelProvider {
  readonly id = "deepseek";
  readonly model: string;

  constructor(private readonly config: DeepSeekConfig) {
    this.model = config.model;
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    return [{
      id: this.model,
      displayName: this.model,
      provider: this.id,
      supportsTools: true,
      contextWindow: 128_000,
    }];
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    if (!modelId.trim()) throw new ProviderError("invalid_request", "A DeepSeek model ID is required.");
    return {
      id: modelId,
      displayName: modelId,
      provider: this.id,
      supportsTools: true,
      contextWindow: 128_000,
    };
  }

  async *generate(request: ModelRequest, options: ModelRequestOptions = {}): AsyncIterable<ModelEvent> {
    const apiKey = this.config.apiKey ?? process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new ProviderError("auth", "Set DEEPSEEK_API_KEY or configure the DeepSeek plugin.");
    }

    const endpoint = `${this.config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: request.model ?? this.model,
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
      throw providerError(response.status, `DeepSeek request failed (${response.status}): ${detail.slice(0, 1_000)}`);
    }
    if (!response.body) throw new ProviderError("network", "DeepSeek returned an empty event stream.");

    const calls = new Map<number, StreamToolCall>();
    let stopReason: string | undefined;
    for await (const data of sseData(response.body)) {
      if (data === "[DONE]") break;
      if (!data) continue;
      let chunk: ChatCompletionChunk;
      try {
        chunk = JSON.parse(data) as ChatCompletionChunk;
      } catch (error) {
        throw new ProviderError("invalid_request", "DeepSeek returned malformed stream data.", { cause: error });
      }
      if (chunk.error) throw new ProviderError("unknown", chunk.error.message ?? "DeepSeek stream failed.");

      if (chunk.usage) {
        yield {
          type: "usage",
          inputTokens: chunk.usage.prompt_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens ?? 0,
          ...(chunk.usage.prompt_cache_hit_tokens === undefined
            ? {}
            : { cacheReadTokens: chunk.usage.prompt_cache_hit_tokens }),
          ...(chunk.usage.prompt_cache_miss_tokens === undefined
            ? {}
            : { cacheWriteTokens: chunk.usage.prompt_cache_miss_tokens }),
        };
      }

      for (const choice of chunk.choices ?? []) {
        const delta = choice.delta;
        if (delta?.content) yield { type: "text_delta", text: delta.content };
        for (const fragment of delta?.tool_calls ?? []) {
          const call = calls.get(fragment.index) ?? { id: "", name: "", arguments: "" };
          if (fragment.id) call.id += fragment.id;
          if (fragment.function?.name) call.name += fragment.function.name;
          if (fragment.function?.arguments) call.arguments += fragment.function.arguments;
          calls.set(fragment.index, call);
        }
        if (choice.finish_reason) stopReason = choice.finish_reason;
      }
    }

    for (const [index, call] of [...calls.entries()].sort(([left], [right]) => left - right)) {
      if (!call.id || !call.name) {
        throw new ProviderError("invalid_request", "DeepSeek returned an incomplete tool call.");
      }
      let args: unknown;
      try {
        args = JSON.parse(call.arguments || "{}");
      } catch (error) {
        throw new ProviderError("invalid_request", `DeepSeek returned invalid arguments for tool call ${index}.`, { cause: error });
      }
      yield { type: "tool_call", id: call.id, name: call.name, arguments: args };
    }
    yield {
      type: "done",
      stopReason: stopReason === "tool_calls" ? "tool_use" : "end_turn",
    };
  }
}

export const deepSeek = definePlugin<DeepSeekConfig>({
  name: "@vibeharness/agent.deepseek",
  version: "0.1.0",
  configSchema,
  provides: [DeepSeekModelToken],
}, (context) => {
  context.provide(DeepSeekModelToken, new DeepSeekProvider(context.config));
});
