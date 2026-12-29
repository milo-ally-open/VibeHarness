import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  createServiceToken,
  definePlugin,
  isContextOverflowError,
  ProviderError,
  type ConversationMessage,
  type ModelEvent,
  type ModelInfo,
  type ModelProvider,
  type ModelRequest,
  type ModelRequestOptions,
  type ServiceToken,
  type Usage,
} from "@vibeharness/sdk";
import { z } from "zod";
import { deepSeekWebSearch } from "./deepSeekSearch.js";
import {
  readProviderModelReasoningCapabilities,
  resolveModelReasoningCapabilities,
} from "../modelCapabilities.js";
import {
  EncryptedJsonStore,
  type BuiltInAccountProfile,
} from "../builtInProvider.js";
import { readSseEvents } from "../Stream/sse.js";
import { parseCompleteToolArguments } from "../Stream/toolArguments.js";
import type { WebSearchOptions, WebSearchResult } from "../webSearch.js";
import { withUnavailableImages } from "../imageAvailability.js";

const configSchema = z.object({
  apiKey: z.string().min(1).optional(),
  baseUrl: z.string().url().default("https://api.deepseek.com/anthropic"),
  model: z.string().min(1).default("deepseek-flash"),
  supportsVision: z.boolean().optional(),
  credentialsPath: z.string().min(1).optional(),
  useStoredProfile: z.boolean().default(true),
});

type DeepSeekConfig = z.infer<typeof configSchema>;

interface StoredDeepSeekProfile {
  readonly apiKey?: string;
  readonly reasoningEffort?: string;
}

export interface DeepSeekModelProvider extends ModelProvider {
  readonly model: string;
  getProfile(): Promise<BuiltInAccountProfile>;
  setApiKey(apiKey: string): Promise<BuiltInAccountProfile>;
  clearApiKey(): Promise<BuiltInAccountProfile>;
  updateReasoningSettings(settings: { reasoningEffort: string }): Promise<BuiltInAccountProfile>;
  supportsWebSearch(): boolean;
  searchWeb(query: string, options?: WebSearchOptions): Promise<WebSearchResult>;
}

export type DeepSeekFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function discoverAnthropicMessagesModels(
  baseUrl: string,
  apiKey?: string,
  fetcher: DeepSeekFetch = fetch,
): Promise<Array<{
  id: string;
  displayName?: string;
  contextWindow?: number;
  reasoningEfforts?: Array<{ value: string; label?: string | undefined }>;
  recommendedReasoningEffort?: string;
}>> {
  const base = baseUrl.replace(/\/+$/, "").replace(/\/v1\/messages$/u, "").replace(/\/v1$/u, "");
  const response = await fetcher(`${base}/v1/models`, {
    headers: {
      "anthropic-version": "2023-06-01",
      ...(apiKey ? { "x-api-key": apiKey } : {}),
    },
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new ProviderError("invalid_request", `Model discovery failed (${response.status}): ${detail}`);
  }
  const payload = await response.json() as { data?: Array<Record<string, unknown>> };
  return (payload.data ?? []).flatMap((model) => {
    if (typeof model.id !== "string") return [];
    const rawContextWindow = model.context_window
      ?? model.contextWindow
      ?? model.input_token_limit
      ?? model.inputTokenLimit;
    const capabilities = resolveModelReasoningCapabilities(
      model.id,
      readProviderModelReasoningCapabilities(model),
    );
    return [{
      id: model.id,
      ...(typeof model.display_name === "string" ? { displayName: model.display_name } : {}),
      ...(typeof rawContextWindow === "number"
        && Number.isSafeInteger(rawContextWindow)
        && rawContextWindow > 0
        && rawContextWindow <= 10_000_000
        ? { contextWindow: rawContextWindow }
        : {}),
      ...capabilities,
    }];
  });
}

export const DeepSeekModelToken: ServiceToken<DeepSeekModelProvider> = createServiceToken(
  "vibeharness.agent.model.deepseek",
);

type AnthropicMessage = {
  role: "user" | "assistant";
  content: string | readonly Record<string, unknown>[];
};

type ToolUseBlock = {
  id: string;
  name: string;
  input: unknown;
  partialJson: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageContent(
  message: ConversationMessage,
  supportsVision: boolean,
): string | Record<string, unknown>[] {
  if (!message.images?.length) return message.content;
  if (!supportsVision) return withUnavailableImages(message.content, message.images.length);
  return [
    ...(message.content ? [{ type: "text", text: message.content }] : []),
    ...imageBlocks(message),
  ];
}

function imageBlocks(message: ConversationMessage): Record<string, unknown>[] {
  return (message.images ?? []).map((image) => ({
    type: "image",
    source: {
      type: "base64",
      media_type: image.mimeType,
      data: image.data,
    },
  }));
}

function toMessages(
  messages: readonly ConversationMessage[],
  source: {
    readonly model: string;
    readonly providerId: string;
    readonly endpoint: string;
    readonly supportsVision: boolean;
  },
): { system: string[]; messages: AnthropicMessage[] } {
  const system: string[] = [];
  const output: AnthropicMessage[] = [];

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (message.role === "system" || message.role === "developer") {
      if (message.content.trim()) system.push(message.content);
      continue;
    }

    if (message.role === "tool") {
      const results: Record<string, unknown>[] = [];
      while (index < messages.length && messages[index]?.role === "tool") {
        const result = messages[index]!;
        results.push({
          type: "tool_result",
          tool_use_id: result.toolCallId,
          content: messageContent(result, source.supportsVision),
          ...(result.isError ? { is_error: true } : {}),
        });
        index += 1;
      }
      index -= 1;
      output.push({ role: "user", content: results });
      continue;
    }

    const blocks: Record<string, unknown>[] = [];
    if (message.content.trim().length > 0) blocks.push({ type: "text", text: message.content });
    if (source.supportsVision) {
      blocks.push(...imageBlocks(message));
    } else if (message.images?.length) {
      blocks.push({ type: "text", text: withUnavailableImages("", message.images.length) });
    }
    for (const call of message.toolCalls ?? []) {
      blocks.push({
        type: "tool_use",
        id: call.id,
        name: call.name,
        input: isRecord(call.arguments) ? call.arguments : {},
      });
    }
    const previousMessages = message.metadata?.vibeharnessDeepSeekMessages;
    const rawOriginalBlocks = isRecord(previousMessages)
      && previousMessages.model === source.model
      && previousMessages.providerId === source.providerId
      && previousMessages.endpoint === source.endpoint
      && Array.isArray(previousMessages.blocks)
      ? previousMessages.blocks.filter(isRecord)
      : undefined;
    const originalBlocks = rawOriginalBlocks && rawOriginalBlocks.length > 0
      ? rawOriginalBlocks
      : undefined;
    if (!originalBlocks && blocks.length === 0) {
      continue;
    }
    output.push({
      role: message.role === "assistant" ? "assistant" : "user",
      content: originalBlocks
        ?? (blocks.length === 1 && blocks[0]?.type === "text"
          ? String(blocks[0].text)
          : blocks),
    });
  }

  return { system, messages: output };
}

function providerError(status: number, message: string): ProviderError {
  const overflowMessage = isContextOverflowError(message);
  const kind = status === 413 || (status === 400 && overflowMessage)
    ? "overflow"
    : status === 401 || status === 403
      ? "auth"
      : status === 408
        ? "timeout"
        : status === 429
          ? "rate_limit"
          : status >= 500
            ? "server"
            : "invalid_request";
  return new ProviderError(kind, message, { status });
}

function parseUsage(value: unknown): Usage | undefined {
  if (!isRecord(value)) return undefined;
  const inputTokens = typeof value.input_tokens === "number" ? value.input_tokens : 0;
  const outputTokens = typeof value.output_tokens === "number" ? value.output_tokens : 0;
  const cacheReadTokens = typeof value.cache_read_input_tokens === "number"
    ? value.cache_read_input_tokens
    : undefined;
  const cacheWriteTokens = typeof value.cache_creation_input_tokens === "number"
    ? value.cache_creation_input_tokens
    : undefined;
  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
  };
}

export class DeepSeekProvider implements DeepSeekModelProvider {
  readonly id = "deepseek-messages";
  readonly model: string;
  readonly #config: DeepSeekConfig;
  readonly #fetch: DeepSeekFetch;
  readonly #store: EncryptedJsonStore<StoredDeepSeekProfile>;
  #catalogCache: { readonly expiresAt: number; readonly models: readonly ModelInfo[] } | undefined;

  constructor(
    config: DeepSeekConfig | z.input<typeof configSchema>,
    fetcher: DeepSeekFetch = fetch,
  ) {
    this.#config = configSchema.parse(config);
    this.#fetch = fetcher;
    this.model = this.#config.model;
    const localData = process.env.LOCALAPPDATA ?? resolve(homedir(), ".local", "share");
    this.#store = new EncryptedJsonStore<StoredDeepSeekProfile>(
      resolve(this.#config.credentialsPath ?? resolve(localData, "VibeHarness", "deepseek.enc")),
      "DeepSeek",
      false,
    );
  }

  async getProfile(): Promise<BuiltInAccountProfile> {
    const stored = await this.#readStoredQuietly();
    const envKey = this.#config.apiKey ?? (this.#config.useStoredProfile ? process.env.DEEPSEEK_API_KEY?.trim() : undefined);
    const hasStoredKey = Boolean(stored?.apiKey);
    const authMode: BuiltInAccountProfile["authMode"] = hasStoredKey
      ? "api_key"
      : envKey
        ? "env"
        : "none";
    return {
      connected: authMode !== "none",
      authMode,
      hasApiKey: hasStoredKey || Boolean(envKey),
      supportsOAuth: false,
      ...(stored?.reasoningEffort === undefined ? {} : { reasoningEffort: stored.reasoningEffort }),
    };
  }

  async setApiKey(apiKey: string): Promise<BuiltInAccountProfile> {
    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error("DeepSeek API key must not be empty.");
    const previous = await this.#store.read();
    await this.#store.write({
      apiKey: trimmed,
      ...(previous?.reasoningEffort ? { reasoningEffort: previous.reasoningEffort } : {}),
    });
    this.#catalogCache = undefined;
    return this.getProfile();
  }

  async clearApiKey(): Promise<BuiltInAccountProfile> {
    const previous = await this.#store.read();
    if (previous?.reasoningEffort) {
      await this.#store.write({ reasoningEffort: previous.reasoningEffort });
    } else {
      await this.#store.clear();
    }
    this.#catalogCache = undefined;
    return this.getProfile();
  }

  async updateReasoningSettings(settings: { reasoningEffort: string }): Promise<BuiltInAccountProfile> {
    const reasoningEffort = settings.reasoningEffort.trim();
    if (reasoningEffort.length > 50) throw new Error("Reasoning effort must be 50 characters or fewer.");
    const previous = await this.#store.read();
    await this.#store.write({
      ...(previous?.apiKey ? { apiKey: previous.apiKey } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    });
    return this.getProfile();
  }

  async #readStoredQuietly(): Promise<StoredDeepSeekProfile | undefined> {
    if (!this.#config.useStoredProfile) return undefined;
    try {
      return await this.#store.read();
    } catch {
      return undefined;
    }
  }

  async #resolveApiKey(): Promise<string | undefined> {
    const stored = await this.#readStoredQuietly();
    return stored?.apiKey ?? this.#config.apiKey
      ?? (this.#config.useStoredProfile ? process.env.DEEPSEEK_API_KEY?.trim() : undefined);
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    if (this.#catalogCache && this.#catalogCache.expiresAt > Date.now()) return this.#catalogCache.models;
    const apiKey = await this.#resolveApiKey();
    let discovered: Awaited<ReturnType<typeof discoverAnthropicMessagesModels>> = [];
    try {
      discovered = await discoverAnthropicMessagesModels(this.#config.baseUrl, apiKey, this.#fetch);
    } catch {
      // Keep an explicitly configured model selectable when the provider has no catalog endpoint.
    }
    const entries = [...discovered];
    if (!entries.some((entry) => entry.id === this.model)) entries.push({ id: this.model });
    const models = entries.map((entry) => {
      const reasoning = resolveModelReasoningCapabilities(entry.id, entry);
      return {
        id: entry.id,
        displayName: entry.displayName ?? entry.id,
        provider: this.id,
        contextWindow: entry.contextWindow ?? 128_000,
        ...(entry.id === this.model ? { maxOutputTokens: 8_192 } : {}),
        ...(entry.id === this.model ? { vision: this.#config.supportsVision ?? isVisionModel(entry.id) } : {}),
        supportsTools: true,
        ...reasoning,
      };
    });
    this.#catalogCache = { expiresAt: Date.now() + 60_000, models };
    return models;
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    const model = (await this.listModels()).find((entry) => entry.id === modelId);
    if (!model) throw new ProviderError("invalid_request", `Model '${modelId}' is not available for DeepSeek Messages.`);
    return model;
  }

  async searchWeb(query: string, options: WebSearchOptions = {}): Promise<WebSearchResult> {
    const apiKey = await this.#resolveApiKey();
    return deepSeekWebSearch(apiKey, query, options, this.#fetch);
  }

  supportsWebSearch(): boolean {
    return Boolean(this.#config.apiKey ?? process.env.DEEPSEEK_API_KEY?.trim());
  }

  async *generate(request: ModelRequest, options: ModelRequestOptions = {}): AsyncIterable<ModelEvent> {
    const model = request.model ?? this.model;
    const endpoint = `${this.#config.baseUrl.replace(/\/+$/, "")}/v1/messages`;
    const mapped = toMessages(request.messages, {
      model,
      providerId: this.id,
      endpoint,
      supportsVision: this.#config.supportsVision ?? isVisionModel(model),
    });
    const system = [request.instructions, ...mapped.system].filter((item): item is string => Boolean(item?.trim()));
    const stored = await this.#readStoredQuietly();
    const apiKey = stored?.apiKey ?? this.#config.apiKey
      ?? (this.#config.useStoredProfile ? process.env.DEEPSEEK_API_KEY?.trim() : undefined);
    const reasoningEffort = typeof request.metadata?.reasoningEffort === "string"
      ? request.metadata.reasoningEffort
      : stored?.reasoningEffort;
    const body = {
      model,
      max_tokens: request.maxOutputTokens ?? 8_192,
      stream: true,
      ...(system.length ? { system: system.join("\n\n") } : {}),
      messages: mapped.messages,
      ...(request.tools?.length ? {
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.jsonSchema,
        })),
      } : {}),
      ...(reasoningEffort ? {
        thinking: { type: "enabled" },
        output_config: { effort: reasoningEffort },
      } : {}),
    };
    const response = await this.#fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        ...(apiKey ? { "x-api-key": apiKey } : {}),
      },
      body: JSON.stringify(body),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw providerError(
        response.status,
        `DeepSeek Messages request failed (${response.status}): ${detail.slice(0, 1_000)}`,
      );
    }
    if (!response.body) throw new ProviderError("network", "DeepSeek Messages returned no event stream.");

    const toolUses = new Map<number, ToolUseBlock>();
    const readyToolUses = new Set<number>();
    const contentBlocks = new Map<number, Record<string, unknown>>();
    let completed = false;
    let stopReason: string | undefined;
    for await (const event of readSseEvents(response.body, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      isProgress: (candidate) => candidate.type === "content_block_start"
        || candidate.type === "content_block_delta",
    })) {
      const type = event.type;
      if (type === "error") {
        const detail = isRecord(event.error) && typeof event.error.message === "string"
          ? event.error.message
          : "DeepSeek Messages stream failed.";
        throw providerError(400, detail);
      }
      if (type === "message_start" && isRecord(event.message)) {
        // DeepSeek's message_delta usage is the final billed total. message_start reports
        // an initial snapshot and must not be added to that total.
      } else if (type === "content_block_start" && isRecord(event.content_block)) {
        const block = event.content_block;
        if (typeof event.index === "number") contentBlocks.set(event.index, { ...block });
        if (block.type === "tool_use" && typeof event.index === "number") {
          const tool = {
            id: String(block.id ?? ""),
            name: String(block.name ?? ""),
            input: block.input ?? {},
            partialJson: "",
          };
          toolUses.set(event.index, tool);
          if (tool.id && tool.name) {
            yield {
              type: "tool_call_delta",
              id: tool.id,
              name: tool.name,
              argumentsDelta: "",
            };
          }
        } else if (block.type === "text" && typeof block.text === "string") {
          yield { type: "text_delta", text: block.text };
        }
      } else if (type === "content_block_delta" && typeof event.index === "number" && isRecord(event.delta)) {
        const delta = event.delta;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          yield { type: "text_delta", text: delta.text };
          const block = contentBlocks.get(event.index);
          if (block) block.text = `${typeof block.text === "string" ? block.text : ""}${delta.text}`;
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          yield { type: "reasoning_delta", text: delta.thinking };
          const block = contentBlocks.get(event.index);
          if (block) block.thinking = `${typeof block.thinking === "string" ? block.thinking : ""}${delta.thinking}`;
        } else if (delta.type === "signature_delta" && typeof delta.signature === "string") {
          const block = contentBlocks.get(event.index);
          if (block) block.signature = `${typeof block.signature === "string" ? block.signature : ""}${delta.signature}`;
        } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const tool = toolUses.get(event.index);
          if (tool) {
            tool.partialJson += delta.partial_json;
            yield {
              type: "tool_call_delta",
              id: tool.id,
              name: tool.name,
              argumentsDelta: delta.partial_json,
            };
            const argumentsValue = parseCompleteToolArguments(tool.partialJson);
            if (argumentsValue
              && tool.id
              && tool.name
              && !readyToolUses.has(event.index)) {
              readyToolUses.add(event.index);
              yield {
                type: "tool_call_ready",
                id: tool.id,
                name: tool.name,
                arguments: argumentsValue,
              };
            }
          }
        }
      } else if (type === "content_block_stop" && typeof event.index === "number") {
        const tool = toolUses.get(event.index);
        if (tool) {
          let args = tool.input;
          if (tool.partialJson) {
            try {
              args = JSON.parse(tool.partialJson);
            } catch (error) {
              throw new ProviderError(
                "invalid_request",
                `DeepSeek returned invalid tool input for '${tool.name}'.`,
                { cause: error },
              );
            }
          }
          const block = contentBlocks.get(event.index);
          if (block) block.input = args;
          if (!tool.id || !tool.name) {
            throw new ProviderError("invalid_request", "DeepSeek returned an incomplete tool call.");
          }
          yield { type: "tool_call", id: tool.id, name: tool.name, arguments: args };
          toolUses.delete(event.index);
          readyToolUses.delete(event.index);
        }
      } else if (type === "message_delta") {
        if (isRecord(event.delta) && typeof event.delta.stop_reason === "string") {
          stopReason = event.delta.stop_reason;
        }
        const usage = parseUsage(event.usage);
        if (usage) yield { type: "usage", ...usage };
      } else if (type === "message_stop") {
        completed = true;
        yield {
          type: "done",
          stopReason: stopReason === "tool_use"
            ? "tool_use"
            : stopReason === "max_tokens"
              ? "max_tokens"
              : "end_turn",
          metadata: {
            vibeharnessDeepSeekMessages: {
              model,
              providerId: this.id,
              endpoint,
              blocks: [...contentBlocks.entries()]
                .sort(([left], [right]) => left - right)
                .map(([, block]) => block),
            },
          },
        };
      }
    }
    if (!completed) throw new ProviderError("network", "DeepSeek Messages stream ended before message_stop.");
  }
}

function isVisionModel(model: string): boolean {
  return model === "deepseek-flash" || model === "deepseek-v4-flash-vision-exp";
}

export const deepSeek = definePlugin<DeepSeekConfig>({
  name: "@vibeharness/agent.deepseek",
  version: "0.1.0",
  configSchema,
  provides: [DeepSeekModelToken],
}, (context) => {
  context.provide(DeepSeekModelToken, new DeepSeekProvider(context.config));
});
