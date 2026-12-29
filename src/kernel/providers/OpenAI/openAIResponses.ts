import { createHash } from "node:crypto";
import {
  CompactionUnavailableError,
  isContextOverflowError,
  ProviderError,
  type ConversationMessage,
  type ModelCompactionResult,
  type ModelEvent,
  type ModelInfo,
  type ModelProvider,
  type ModelRequest,
  type ModelRequestOptions,
  type Usage,
} from "@vibeharness/sdk";
import type { ConfiguredProvider } from "./providerSettings.js";
import { withUnavailableImages } from "../imageAvailability.js";
import { readSseEvents } from "../Stream/sse.js";
import { parseCompleteToolArguments } from "../Stream/toolArguments.js";
import {
  readProviderModelReasoningCapabilities,
  resolveModelReasoningCapabilities,
} from "../modelCapabilities.js";

export type ResponsesFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

type FunctionCall = { id: string; callId: string; name: string; arguments: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function responsesUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  if (base.endsWith("/responses")) return base;
  if (/\/v\d+$/.test(base)) return `${base}/responses`;
  return `${base}/v1/responses`;
}

export async function discoverOpenAIResponsesModels(
  baseUrl: string,
  apiKey?: string,
  fetcher: ResponsesFetch = fetch,
): Promise<Array<{
  id: string;
  displayName?: string;
  reasoningEfforts?: Array<{ value: string; label?: string | undefined }>;
  recommendedReasoningEffort?: string;
}>> {
  const endpoint = responsesUrl(baseUrl).replace(/\/responses$/, "/models");
  const response = await fetcher(endpoint, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new ProviderError("invalid_request", `Model discovery failed (${response.status}): ${detail}`);
  }
  const payload = await response.json() as { data?: Array<Record<string, unknown>> };
  return (payload.data ?? []).flatMap((model) => typeof model.id === "string"
    ? [{
      id: model.id,
      ...(typeof model.name === "string" ? { displayName: model.name } : {}),
      ...resolveModelReasoningCapabilities(
        model.id,
        readProviderModelReasoningCapabilities(model),
      ),
    }]
    : []);
}

export interface ResponsesSource {
  readonly model?: string;
  readonly providerId: string;
  readonly endpoint: string;
  readonly vision?: boolean;
}

export function toResponsesInput(
  message: ConversationMessage,
  source: ResponsesSource,
): Record<string, unknown>[] {
  const compacted = message.metadata?.vibeharnessOpenAICompaction;
  if (hasCompatibleItems(compacted, source)) {
    return compacted.items.filter(isRecord);
  }
  const previousResponse = message.metadata?.vibeharnessOpenAIResponses;
  if (hasCompatibleItems(previousResponse, source)) {
    return previousResponse.items.filter(isRecord);
  }
  if (message.role === "tool") {
    if (!message.toolCallId) {
      throw new ProviderError("invalid_request", "Tool result messages need a toolCallId for the Responses API.");
    }
    return [{
      type: "function_call_output",
      call_id: message.toolCallId,
      output: responsesContent(message.content, message.images, source.vision),
    }];
  }
  const role = message.role === "system" ? "developer" : message.role;
  const items: Record<string, unknown>[] = [];
  if (message.content || message.images?.length || !message.toolCalls?.length) {
    items.push({
      role,
      content: responsesContent(message.content, message.images, source.vision),
    });
  }
  for (const call of message.toolCalls ?? []) {
    items.push({
      type: "function_call",
      call_id: call.id,
      name: call.name,
      arguments: JSON.stringify(call.arguments),
    });
  }
  return items;
}

function responsesContent(
  text: string,
  images: ConversationMessage["images"],
  supportsVision = true,
): string | Record<string, string>[] {
  if (!images?.length) return text;
  if (!supportsVision) return withUnavailableImages(text, images.length);
  return [
    ...(text ? [{ type: "input_text", text }] : []),
    ...images.map((image) => ({
      type: "input_image",
      image_url: `data:${image.mimeType};base64,${image.data}`,
    })),
  ];
}

function hasCompatibleItems(
  value: unknown,
  source: ResponsesSource,
): value is Record<string, unknown> & { readonly items: unknown[] } {
  return isRecord(value)
    && value.model === source.model
    && value.providerId === source.providerId
    && value.endpoint === source.endpoint
    && Array.isArray(value.items);
}

function modelInfo(provider: ConfiguredProvider, modelId: string): ModelInfo {
  const model = provider.models.find((entry) => entry.id === modelId && entry.enabled);
  if (!model) {
    throw new ProviderError("invalid_request", `Model '${modelId}' is not enabled for '${provider.name}'.`);
  }
  const reasoning = resolveModelReasoningCapabilities(model.id, model);
  return {
    id: model.id,
    displayName: model.displayName ?? model.id,
    provider: provider.id,
    contextWindow: model.contextWindow,
    ...(model.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: model.maxOutputTokens }),
    ...(model.vision === undefined ? {} : { vision: model.vision }),
    ...reasoning,
    supportsTools: true,
  };
}

function usage(value: unknown): Usage | undefined {
  if (!isRecord(value)) return undefined;
  const details = isRecord(value.input_tokens_details) ? value.input_tokens_details : undefined;
  const inputTokens = typeof value.input_tokens === "number" ? value.input_tokens : 0;
  const cacheReadTokens = typeof details?.cached_tokens === "number"
    ? details.cached_tokens
    : 0;
  const cacheWriteTokens = typeof details?.cache_write_tokens === "number"
    ? details.cache_write_tokens
    : 0;
  return {
    inputTokens: Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens),
    outputTokens: typeof value.output_tokens === "number" ? value.output_tokens : 0,
    ...(typeof details?.cached_tokens === "number" ? { cacheReadTokens } : {}),
    ...(typeof details?.cache_write_tokens === "number" ? { cacheWriteTokens } : {}),
  };
}

function promptCacheKey(request: ModelRequest): string | undefined {
  const sessionId = request.metadata?.sessionId;
  if (typeof sessionId !== "string" || sessionId.length === 0) return undefined;

  const purpose = request.metadata?.purpose;
  const scope = typeof purpose === "string" && purpose.length > 0
    ? `${sessionId}\u0000${purpose}`
    : sessionId;
  const digest = createHash("sha256").update(scope, "utf8").digest("hex").slice(0, 48);
  return `vh_${digest}`;
}

export class OpenAIResponsesProvider implements ModelProvider {
  readonly id: string;
  readonly #config: ConfiguredProvider;
  readonly #fetch: ResponsesFetch;

  constructor(config: ConfiguredProvider, fetcher: ResponsesFetch = fetch) {
    this.id = config.id;
    this.#config = config;
    this.#fetch = fetcher;
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    return this.#config.models.filter((model) => model.enabled).map((model) => modelInfo(this.#config, model.id));
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    return modelInfo(this.#config, modelId);
  }

  getCompactionReplayIdentity(modelId?: string): string | undefined {
    const model = modelId ?? this.#config.models.find((entry) => entry.enabled)?.id;
    if (!model) return undefined;
    return `${this.id}\u0000${responsesUrl(this.#config.baseUrl)}\u0000${model}`;
  }

  async *generate(request: ModelRequest, options: ModelRequestOptions = {}): AsyncIterable<ModelEvent> {
    const modelId = request.model ?? this.#config.models.find((model) => model.enabled)?.id;
    if (!modelId) throw new ProviderError("invalid_request", "No enabled model is configured.");
    const configuredModel = this.#config.models.find(
      (model) => model.id === modelId && model.enabled,
    );
    const reasoningEffort = typeof request.metadata?.reasoningEffort === "string"
      ? request.metadata.reasoningEffort
      : configuredModel?.reasoningEffort ?? this.#config.reasoningEffort;
    const reasoningSummary = configuredModel?.reasoningSummary ?? this.#config.reasoningSummary;
    modelInfo(this.#config, modelId);
    const endpoint = responsesUrl(this.#config.baseUrl);
    const cacheKey = new URL(endpoint).hostname === "api.openai.com"
      ? promptCacheKey(request)
      : undefined;
    const response = await this.#fetch(endpoint, {
      method: "POST",
      headers: {
        ...(this.#config.apiKey ? { authorization: `Bearer ${this.#config.apiKey}` } : {}),
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: modelId,
        input: request.messages.flatMap((message) => toResponsesInput(message, {
          model: modelId,
          providerId: this.id,
          endpoint,
          ...(modelInfo(this.#config, modelId).vision === undefined
            ? {}
            : { vision: modelInfo(this.#config, modelId).vision }),
        })),
        store: false,
        stream: true,
        ...(cacheKey === undefined ? {} : { prompt_cache_key: cacheKey }),
        ...(request.maxOutputTokens === undefined
          ? {}
          : { max_output_tokens: request.maxOutputTokens }),
        ...(reasoningEffort
          ? {
              reasoning: {
                effort: reasoningEffort,
                ...(reasoningSummary && reasoningSummary !== "none"
                  ? { summary: reasoningSummary }
                  : {}),
              },
            }
          : {}),
        ...(request.instructions ? { instructions: request.instructions } : {}),
        ...(request.tools?.length ? {
          tools: request.tools.map((tool) => ({
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.jsonSchema,
          })),
        } : {}),
      }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw providerError(
        response.status,
        `${this.#config.name} Responses request failed: ${detail.slice(0, 1_000)}`,
      );
    }
    if (!response.body) {
      throw new ProviderError("network", `${this.#config.name} returned an empty Responses stream.`);
    }

    const calls = new Map<string, FunctionCall>();
    const readyCalls = new Set<string>();
    const readyEvent = (call: FunctionCall): ModelEvent | undefined => {
      if (readyCalls.has(call.id)) return undefined;
      const argumentsValue = parseCompleteToolArguments(call.arguments);
      if (!argumentsValue) return undefined;
      readyCalls.add(call.id);
      return {
        type: "tool_call_ready",
        id: call.callId,
        name: call.name,
        arguments: argumentsValue,
      };
    };
    let completed = false;
    let stopReason: "end_turn" | "tool_use" = "end_turn";
    for await (const event of readSseEvents(response.body, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      isProgress: (candidate) => typeof candidate.type === "string"
        && candidate.type.endsWith(".delta")
        && typeof candidate.delta === "string",
    })) {
      if (event.type === "response.reasoning_summary_text.delta"
        && typeof event.delta === "string") {
        yield { type: "reasoning_delta", text: event.delta };
      } else if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
        yield { type: "text_delta", text: event.delta };
      } else if (event.type === "response.output_item.added" && isFunctionCall(event.item)) {
        const call: FunctionCall = {
          id: event.item.id,
          callId: event.item.call_id ?? event.item.id,
          name: event.item.name,
          arguments: typeof event.item.arguments === "string" ? event.item.arguments : "",
        };
        calls.set(event.item.id, call);
        stopReason = "tool_use";
        yield {
          type: "tool_call_delta",
          id: event.item.call_id ?? event.item.id,
          name: event.item.name,
          argumentsDelta: typeof event.item.arguments === "string" ? event.item.arguments : "",
        };
        const ready = readyEvent(call);
        if (ready) yield ready;
      } else if (event.type === "response.function_call_arguments.delta"
        && typeof event.item_id === "string" && typeof event.delta === "string") {
        const call = calls.get(event.item_id);
        if (call) {
          call.arguments += event.delta;
          yield {
            type: "tool_call_delta",
            id: call.callId,
            name: call.name,
            argumentsDelta: event.delta,
          };
          const ready = readyEvent(call);
          if (ready) yield ready;
        }
      } else if (event.type === "response.output_item.done" && isFunctionCall(event.item)) {
        const call = calls.get(event.item.id);
        const encoded = call?.arguments || event.item.arguments || "{}";
        let argumentsValue: unknown;
        try {
          argumentsValue = JSON.parse(encoded);
        } catch (error) {
          throw new ProviderError(
            "invalid_request",
            `Model returned invalid arguments for '${event.item.name}'.`,
            { cause: error },
          );
        }
        calls.delete(event.item.id);
        readyCalls.delete(event.item.id);
        yield {
          type: "tool_call",
          id: call?.callId ?? event.item.call_id ?? event.item.id,
          name: event.item.name,
          arguments: argumentsValue,
        };
      } else if (event.type === "response.completed") {
        completed = true;
        const reported = isRecord(event.response) ? usage(event.response.usage) : undefined;
        if (reported) yield { type: "usage", ...reported };
        const output = isRecord(event.response) && Array.isArray(event.response.output)
          ? event.response.output.filter(isRecord)
          : undefined;
        yield {
          type: "done",
          stopReason,
          ...(output === undefined ? {} : {
            metadata: {
              vibeharnessOpenAIResponses: {
                model: modelId,
                providerId: this.id,
                endpoint,
                items: output,
              },
            },
          }),
        };
      } else if (event.type === "response.incomplete"
        && isRecord(event.response)
        && isRecord(event.response.incomplete_details)
        && event.response.incomplete_details.reason === "max_output_tokens") {
        completed = true;
        const reported = usage(event.response.usage);
        if (reported) yield { type: "usage", ...reported };
        const output = Array.isArray(event.response.output)
          ? event.response.output.filter(isRecord)
          : undefined;
        yield {
          type: "done",
          stopReason: "max_tokens",
          ...(output === undefined ? {} : {
            metadata: {
              vibeharnessOpenAIResponses: {
                model: modelId,
                providerId: this.id,
                endpoint,
                items: output,
              },
            },
          }),
        };
      } else if (["response.failed", "response.incomplete", "response.error", "error"].includes(String(event.type))) {
        throw responseError(event);
      }
    }
    if (!completed) {
      throw new ProviderError("network", `${this.#config.name} stream ended without response.completed.`);
    }
  }

  async compact(request: ModelRequest, options: ModelRequestOptions = {}): Promise<ModelCompactionResult> {
    const model = request.model ?? this.#config.models.find((entry) => entry.enabled)?.id;
    if (!model) throw new CompactionUnavailableError("Native compaction needs a selected model.");
    modelInfo(this.#config, model);
    const responsesEndpoint = responsesUrl(this.#config.baseUrl);
    const endpoint = responsesEndpoint.replace(/\/responses$/, "/responses/compact");
    const response = await this.#fetch(endpoint, {
      method: "POST",
      headers: {
        ...(this.#config.apiKey ? { authorization: `Bearer ${this.#config.apiKey}` } : {}),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        input: request.messages.flatMap((message) => toResponsesInput(message, {
          model,
          providerId: this.id,
          endpoint: responsesEndpoint,
          ...(modelInfo(this.#config, model).vision === undefined
            ? {}
            : { vision: modelInfo(this.#config, model).vision }),
        })),
        ...(request.instructions ? { instructions: request.instructions } : {}),
        ...(request.tools?.length ? {
          tools: request.tools.map((tool) => ({
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.jsonSchema,
          })),
        } : {}),
      }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      if ([400, 404, 405, 501].includes(response.status)) {
        throw new CompactionUnavailableError(
          `${this.#config.name} does not support Responses compaction (${response.status}).`,
        );
      }
      throw providerError(response.status, `${this.#config.name} compaction failed: ${detail.slice(0, 1_000)}`);
    }
    const result = await response.json() as {
      output?: Array<Record<string, unknown>>;
      usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } };
    };
    const items = result.output ?? [];
    if (!items.some((item) => item.type === "compaction")) {
      throw new CompactionUnavailableError(`${this.#config.name} returned no native compaction item.`);
    }
    const compactUsage = result.usage === undefined ? undefined : usage(result.usage);
    return {
      messages: [{
        role: "assistant",
        content: "Earlier conversation context was compacted by the Responses provider.",
        metadata: {
          vibeharnessOpenAICompaction: {
            model,
            providerId: this.id,
            endpoint: responsesEndpoint,
            items,
          },
        },
      }],
      ...(compactUsage === undefined ? {} : { usage: compactUsage }),
    };
  }
}

function isFunctionCall(value: unknown): value is { id: string; call_id?: string; name: string; arguments?: string } {
  return isRecord(value)
    && value.type === "function_call"
    && typeof value.id === "string"
    && typeof value.name === "string";
}

function providerError(status: number, message: string): ProviderError {
  const overflowMessage = isContextOverflowError(message);
  const kind = status === 413 || (status === 400 && overflowMessage) ? "overflow"
    : status === 401 || status === 403 ? "auth"
    : status === 408 ? "timeout"
      : status === 429 ? "rate_limit"
        : status === 413 ? "overflow"
          : status >= 500 ? "server" : "invalid_request";
  return new ProviderError(kind, message, { status });
}

function responseError(event: Record<string, unknown>): ProviderError {
  const response = isRecord(event.response) ? event.response : undefined;
  const error = response && isRecord(response.error) ? response.error
    : isRecord(event.error) ? event.error : undefined;
  const message = typeof error?.message === "string"
    ? error.message
    : `Responses stream ended with ${String(event.type)}.`;
  const code = typeof error?.code === "string" ? error.code : "";
  const status = typeof response?.status === "number" ? response.status : undefined;
  const kind = /context|token.*limit/i.test(`${code} ${message}`) ? "overflow"
    : status === 408 ? "timeout"
      : status === 429 ? "rate_limit"
        : status !== undefined && status >= 500 ? "server"
          : "unknown";
  return new ProviderError(kind, message, status === undefined ? {} : { status });
}
