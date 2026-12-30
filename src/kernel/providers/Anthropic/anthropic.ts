import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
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
import { openExternal } from "../../platform/module.js";
import { resolveModelReasoningCapabilities } from "../modelCapabilities.js";
import { fetchWithOAuthRecovery, isRevokedOAuthGrant, OAuthGrantRevokedError } from "../oauthRefresh.js";
import {
  EncryptedJsonStore,
  type BuiltInAccountProfile,
} from "../builtInProvider.js";
import { readSseEvents } from "../Stream/sse.js";
import { providerStreamError } from "../Stream/providerStreamError.js";
import { readProviderTokenLimit } from "../modelCapabilities.js";
import { parseCompleteToolArguments } from "../Stream/toolArguments.js";

const configSchema = z.object({
  appName: z.string().min(1).default("VibeHarness"),
  credentialsPath: z.string().min(1).optional(),
  baseUrl: z.string().url().default("https://api.anthropic.com"),
  clientId: z.string().min(1).optional(),
});

type AnthropicConfig = z.infer<typeof configSchema>;
type AnthropicFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ExternalOpener = (url: string) => Promise<void> | void;

const defaultAuthorizeEndpoint = "https://claude.ai/oauth/authorize";
const defaultTokenEndpoint = "https://console.anthropic.com/v1/oauth/token";
const defaultClientId = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const requestedScopes = "org:create_api_key user:profile user:inference";
const oauthBetaHeader = "oauth-2025-04-20";

const BUILTIN_CLAUDE_MODELS: ReadonlyArray<{
  readonly id: string;
  readonly displayName: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
}> = [
  { id: "claude-opus-5-6", displayName: "Claude Opus 5.6", contextWindow: 1_000_000, maxOutputTokens: 32_000 },
  { id: "claude-sonnet-5-6", displayName: "Claude Sonnet 5.6", contextWindow: 1_000_000, maxOutputTokens: 32_000 },
  { id: "claude-fable-5-2", displayName: "Claude Fable 5.2", contextWindow: 1_000_000, maxOutputTokens: 32_000 },
  { id: "claude-opus-5-5", displayName: "Claude Opus 5.5", contextWindow: 200_000, maxOutputTokens: 16_384 },
  { id: "claude-sonnet-5-5", displayName: "Claude Sonnet 5.5", contextWindow: 200_000, maxOutputTokens: 16_384 },
  { id: "claude-haiku-5-5", displayName: "Claude Haiku 5.5", contextWindow: 200_000, maxOutputTokens: 8_192 },
];

interface StoredAnthropicProfile {
  readonly authMode: "oauth" | "api_key";
  readonly apiKey?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
  readonly clientId?: string;
  readonly email?: string;
  readonly reasoningEffort?: string;
}

export interface AnthropicAccountProfile extends BuiltInAccountProfile {}

export interface AnthropicModelProvider extends ModelProvider {
  getProfile(): Promise<AnthropicAccountProfile>;
  signIn(): Promise<AnthropicAccountProfile>;
  signOut(): Promise<void>;
  setApiKey(apiKey: string): Promise<AnthropicAccountProfile>;
  clearApiKey(): Promise<AnthropicAccountProfile>;
  updateReasoningSettings(settings: { reasoningEffort: string }): Promise<AnthropicAccountProfile>;
}

export const AnthropicModelToken: ServiceToken<AnthropicModelProvider> = createServiceToken(
  "vibeharness.agent.model.anthropic",
);

class EncryptedStore {
  constructor(readonly filePath: string) {}

  async read(): Promise<StoredAnthropicProfile | undefined> {
    try {
      const encrypted = await readFile(this.filePath, "utf8");
      const [encodedNonce, encodedTag, encodedCiphertext] = encrypted.split(".");
      if (!encodedNonce || !encodedTag || !encodedCiphertext) {
        throw new Error("Anthropic credential file has an invalid encrypted envelope.");
      }
      const decipher = createDecipheriv("aes-256-gcm", this.#key(), Buffer.from(encodedNonce, "base64url"));
      decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(encodedCiphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
      return JSON.parse(plaintext) as StoredAnthropicProfile;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  async write(profile: StoredAnthropicProfile): Promise<void> {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key(), nonce);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(profile), "utf8"), cipher.final()]);
    const envelope = [nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tempPath, envelope, { encoding: "utf8", mode: 0o600 });
    await rename(tempPath, this.filePath);
  }

  async clear(): Promise<void> {
    try {
      await unlink(this.filePath);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }

  #key(): Buffer {
    const value = process.env.VIBEHARNESS_CREDENTIALS_KEY;
    if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) {
      throw new Error("Set VIBEHARNESS_CREDENTIALS_KEY to a 32-byte hex key to encrypt Anthropic credentials.");
    }
    return Buffer.from(value, "hex");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toAccountProfile(stored: StoredAnthropicProfile | undefined): AnthropicAccountProfile {
  const envKey = process.env.ANTHROPIC_API_KEY?.trim();
  const hasStoredKey = Boolean(stored?.apiKey);
  const hasOAuth = stored?.authMode === "oauth" && Boolean(stored.accessToken);
  const authMode: AnthropicAccountProfile["authMode"] = hasOAuth
    ? "oauth"
    : hasStoredKey
      ? "api_key"
      : envKey
        ? "env"
        : "none";
  return {
    connected: authMode !== "none",
    authMode,
    hasApiKey: hasStoredKey || Boolean(envKey),
    supportsOAuth: true,
    ...(stored?.email === undefined ? {} : { email: stored.email }),
    ...(stored?.reasoningEffort === undefined ? {} : { reasoningEffort: stored.reasoningEffort }),
  };
}

function base64Url(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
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

function messageContent(message: ConversationMessage): string | Record<string, unknown>[] {
  if (!message.images?.length) return message.content;
  return [
    ...(message.content ? [{ type: "text", text: message.content }] : []),
    ...imageBlocks(message),
  ];
}

function toMessages(
  messages: readonly ConversationMessage[],
  source: { readonly model: string; readonly providerId: string; readonly endpoint: string },
): { system: string[]; messages: Array<{ role: "user" | "assistant"; content: string | readonly Record<string, unknown>[] }> } {
  const system: string[] = [];
  const output: Array<{ role: "user" | "assistant"; content: string | readonly Record<string, unknown>[] }> = [];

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
          content: messageContent(result),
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
    blocks.push(...imageBlocks(message));
    for (const call of message.toolCalls ?? []) {
      blocks.push({
        type: "tool_use",
        id: call.id,
        name: call.name,
        input: isRecord(call.arguments) ? call.arguments : {},
      });
    }
    const previous = message.metadata?.vibeharnessAnthropicMessages;
    const rawOriginalBlocks = isRecord(previous)
      && previous.model === source.model
      && previous.providerId === source.providerId
      && previous.endpoint === source.endpoint
      && Array.isArray(previous.blocks)
      ? previous.blocks.filter(isRecord)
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
        ?? (blocks.length === 1 && blocks[0]?.type === "text" ? String(blocks[0].text) : blocks),
    });
  }
  return { system, messages: output };
}

function parseUsage(value: unknown): Partial<Usage> | undefined {
  if (!isRecord(value)) return undefined;
  const inputTokens = typeof value.input_tokens === "number" && Number.isFinite(value.input_tokens)
    ? Math.max(0, value.input_tokens)
    : undefined;
  const outputTokens = typeof value.output_tokens === "number" && Number.isFinite(value.output_tokens)
    ? Math.max(0, value.output_tokens)
    : undefined;
  const cacheReadTokens = typeof value.cache_read_input_tokens === "number" && Number.isFinite(value.cache_read_input_tokens)
    ? Math.max(0, value.cache_read_input_tokens)
    : undefined;
  const cacheWriteTokens = typeof value.cache_creation_input_tokens === "number" && Number.isFinite(value.cache_creation_input_tokens)
    ? Math.max(0, value.cache_creation_input_tokens)
    : undefined;
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
  };
}

function mergeUsageSnapshots(
  initial: Partial<Usage> | undefined,
  final: Partial<Usage> | undefined,
): Usage | undefined {
  if (!initial && !final) return undefined;
  const cacheReadTokens = final?.cacheReadTokens ?? initial?.cacheReadTokens;
  const cacheWriteTokens = final?.cacheWriteTokens ?? initial?.cacheWriteTokens;
  return {
    inputTokens: final?.inputTokens ?? initial?.inputTokens ?? 0,
    outputTokens: final?.outputTokens ?? initial?.outputTokens ?? 0,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
  };
}

function providerError(status: number, message: string): ProviderError {
  const kind = status === 413 || (status === 400 && isContextOverflowError(message))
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

export class AnthropicProvider implements AnthropicModelProvider {
  readonly id = "anthropic";
  readonly #store: EncryptedJsonStore<StoredAnthropicProfile>;
  readonly #baseUrl: string;
  readonly #clientId: string;
  readonly #fetch: AnthropicFetch;
  readonly #openExternal: ExternalOpener;
  #refreshInFlight: Promise<StoredAnthropicProfile> | undefined;
  #catalogCache: { readonly expiresAt: number; readonly models: readonly ModelInfo[] } | undefined;

  constructor(
    config: Partial<AnthropicConfig> = {},
    fetcher: AnthropicFetch = fetch,
    externalOpener: ExternalOpener = openExternal,
  ) {
    const parsed = configSchema.parse(config);
    const localData = process.env.LOCALAPPDATA ?? resolve(homedir(), ".local", "share");
    this.#store = new EncryptedJsonStore<StoredAnthropicProfile>(
      resolve(parsed.credentialsPath ?? resolve(localData, "VibeHarness", "anthropic.enc")),
      "Anthropic",
      false,
    );
    this.#baseUrl = parsed.baseUrl.replace(/\/+$/, "").replace(/\/v1$/u, "");
    this.#clientId = parsed.clientId ?? process.env.VIBEHARNESS_ANTHROPIC_CLIENT_ID ?? defaultClientId;
    this.#fetch = fetcher;
    this.#openExternal = externalOpener;
  }

  async getProfile(): Promise<AnthropicAccountProfile> {
    return toAccountProfile(await this.#store.read());
  }

  async signIn(): Promise<AnthropicAccountProfile> {
    const previous = await this.#store.read();
    const state = base64Url(randomBytes(32));
    const verifier = base64Url(randomBytes(48));
    const challenge = base64Url(createHash("sha256").update(verifier).digest());
    const callback = await this.#authorize({ state, challenge });
    const error = callback.searchParams.get("error");
    if (error) throw new Error(callback.searchParams.get("error_description") ?? `Anthropic sign-in failed: ${error}.`);
    const code = callback.searchParams.get("code");
    const redirectUri = callback.searchParams.get("redirect_uri");
    if (!code || !redirectUri) throw new Error("Anthropic sign-in callback did not contain an authorization code.");

    const response = await this.#fetch(defaultTokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: this.#clientId,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      }),
    });
    if (!response.ok) {
      throw new Error(`Anthropic token exchange failed (${response.status}): ${(await response.text()).slice(0, 400)}`);
    }
    const tokens = await response.json() as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      account?: { email_address?: string };
    };
    if (!tokens.access_token) throw new Error("Anthropic token response did not include an access token.");
    const next: StoredAnthropicProfile = {
      authMode: "oauth",
      ...(previous?.apiKey ? { apiKey: previous.apiKey } : {}),
      ...(previous?.reasoningEffort ? { reasoningEffort: previous.reasoningEffort } : {}),
      accessToken: tokens.access_token,
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : previous?.refreshToken ? { refreshToken: previous.refreshToken } : {}),
      expiresAt: Date.now() + (tokens.expires_in ?? 3_600) * 1_000,
      clientId: this.#clientId,
      ...(tokens.account?.email_address ? { email: tokens.account.email_address } : previous?.email ? { email: previous.email } : {}),
    };
    await this.#store.write(next);
    this.#catalogCache = undefined;
    return toAccountProfile(next);
  }

  async signOut(): Promise<void> {
    const stored = await this.#store.read();
    if (!stored) return;
    if (stored.apiKey) {
      await this.#store.write({
        authMode: "api_key",
        apiKey: stored.apiKey,
        ...(stored.reasoningEffort ? { reasoningEffort: stored.reasoningEffort } : {}),
      });
    } else if (stored.reasoningEffort) {
      await this.#store.write({ authMode: "api_key", reasoningEffort: stored.reasoningEffort });
    } else {
      await this.#store.clear();
    }
    this.#catalogCache = undefined;
  }

  async setApiKey(apiKey: string): Promise<AnthropicAccountProfile> {
    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error("Anthropic API key must not be empty.");
    const previous = await this.#store.read();
    const next: StoredAnthropicProfile = {
      authMode: "api_key",
      apiKey: trimmed,
      ...(previous?.reasoningEffort ? { reasoningEffort: previous.reasoningEffort } : {}),
    };
    await this.#store.write(next);
    this.#catalogCache = undefined;
    return toAccountProfile(next);
  }

  async clearApiKey(): Promise<AnthropicAccountProfile> {
    const previous = await this.#store.read();
    if (!previous) return toAccountProfile(undefined);
    if (previous.accessToken) {
      const next: StoredAnthropicProfile = {
        authMode: "oauth",
        accessToken: previous.accessToken,
        ...(previous.refreshToken ? { refreshToken: previous.refreshToken } : {}),
        ...(previous.expiresAt !== undefined ? { expiresAt: previous.expiresAt } : {}),
        ...(previous.clientId ? { clientId: previous.clientId } : {}),
        ...(previous.email ? { email: previous.email } : {}),
        ...(previous.reasoningEffort ? { reasoningEffort: previous.reasoningEffort } : {}),
      };
      await this.#store.write(next);
      this.#catalogCache = undefined;
      return toAccountProfile(next);
    }
    await this.#store.clear();
    this.#catalogCache = undefined;
    return toAccountProfile(undefined);
  }

  async updateReasoningSettings(settings: { reasoningEffort: string }): Promise<AnthropicAccountProfile> {
    const reasoningEffort = settings.reasoningEffort.trim();
    if (reasoningEffort.length > 50) throw new Error("Reasoning effort must be 50 characters or fewer.");
    const previous = await this.#store.read();
    const next: StoredAnthropicProfile = {
      authMode: previous?.authMode ?? "api_key",
      ...(previous?.apiKey ? { apiKey: previous.apiKey } : {}),
      ...(previous?.accessToken ? { accessToken: previous.accessToken } : {}),
      ...(previous?.refreshToken ? { refreshToken: previous.refreshToken } : {}),
      ...(previous?.expiresAt !== undefined ? { expiresAt: previous.expiresAt } : {}),
      ...(previous?.clientId ? { clientId: previous.clientId } : {}),
      ...(previous?.email ? { email: previous.email } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
    await this.#store.write(next);
    return toAccountProfile(next);
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    const auth = await this.#resolveAuth();
    if (!auth) return [];
    if (this.#catalogCache && this.#catalogCache.expiresAt > Date.now()) return this.#catalogCache.models;

    let models: ModelInfo[] = [];
    try {
      const response = await this.#fetchAuthorized(`${this.#baseUrl}/v1/models`, {
        headers: {
          "anthropic-version": "2023-06-01",
          ...auth.headers,
        },
      });
      if (response.status === 401 || response.status === 403) {
        throw providerError(response.status, `Anthropic model access denied (${response.status}). Check the account or API key permissions.`);
      }
      if (response.ok) {
        const payload = await response.json() as { data?: Array<Record<string, unknown>> };
        models = (payload.data ?? []).flatMap((entry) => {
          if (typeof entry.id !== "string") return [];
          const id = entry.id;
          const displayName = typeof entry.display_name === "string" ? entry.display_name : id;
          const curated = BUILTIN_CLAUDE_MODELS.find((model) => model.id === id);
          const contextWindow = readProviderTokenLimit(entry.context_window) ?? curated?.contextWindow;
          const maxOutputTokens = readProviderTokenLimit(entry.max_tokens) ?? curated?.maxOutputTokens;
          return [{
            id,
            displayName,
            provider: this.id,
            ...(contextWindow === undefined ? {} : { contextWindow }),
            ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
            supportsTools: true,
            vision: true,
            ...resolveModelReasoningCapabilities(id),
          }];
        });
      }
    } catch (error) {
      if (error instanceof OAuthGrantRevokedError || (error instanceof ProviderError && error.kind === "auth")) throw error;
      // Fall back to curated Claude model catalog when /v1/models is unreachable.
    }

    if (models.length === 0) {
      models = BUILTIN_CLAUDE_MODELS.map((entry) => ({
        id: entry.id,
        displayName: entry.displayName,
        provider: this.id,
        contextWindow: entry.contextWindow,
        maxOutputTokens: entry.maxOutputTokens,
        supportsTools: true,
        vision: true,
        ...resolveModelReasoningCapabilities(entry.id),
      }));
    }

    this.#catalogCache = { expiresAt: Date.now() + 60_000, models };
    return models;
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    const models = await this.listModels();
    const matched = models.find((entry) => entry.id === modelId);
    if (matched) return matched;
    return {
      id: modelId,
      displayName: modelId,
      provider: this.id,
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
      supportsTools: true,
      vision: true,
      ...resolveModelReasoningCapabilities(modelId),
    };
  }

  async *generate(request: ModelRequest, options: ModelRequestOptions = {}): AsyncIterable<ModelEvent> {
    const auth = await this.#resolveAuth();
    if (!auth) throw new ProviderError("auth", "Connect an Anthropic account or configure an Anthropic API key first.");
    const model = request.model ?? BUILTIN_CLAUDE_MODELS[0]!.id;
    const endpoint = `${this.#baseUrl}/v1/messages`;
    const mapped = toMessages(request.messages, { model, providerId: this.id, endpoint });
    const system = [request.instructions, ...mapped.system].filter((item): item is string => Boolean(item?.trim()));
    const stored = await this.#store.read();
    const reasoningEffort = typeof request.metadata?.reasoningEffort === "string"
      ? request.metadata.reasoningEffort
      : stored?.reasoningEffort;

    const body = {
      model,
      max_tokens: request.maxOutputTokens ?? 16_384,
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
        thinking: { type: "adaptive" },
        output_config: { effort: reasoningEffort },
      } : {}),
    };

    const response = await this.#fetchAuthorized(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        ...auth.headers,
      },
      body: JSON.stringify(body),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw providerError(response.status, `Anthropic Messages request failed (${response.status}): ${detail.slice(0, 1_000)}`);
    }
    if (!response.body) throw new ProviderError("network", "Anthropic Messages returned no event stream.");

    const toolUses = new Map<number, { id: string; name: string; input: unknown; partialJson: string }>();
    const readyToolUses = new Set<number>();
    const contentBlocks = new Map<number, Record<string, unknown>>();
    let completed = false;
    let stopReason: string | undefined;
    let initialUsage: Partial<Usage> | undefined;
    let finalUsage: Partial<Usage> | undefined;

    for await (const event of readSseEvents(response.body, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      isProgress: (candidate) => candidate.type === "content_block_start" || candidate.type === "content_block_delta",
    })) {
      const type = event.type;
      if (type === "error") {
        throw providerStreamError("anthropic", event.error, "Anthropic Messages stream failed.");
      }
      if (type === "message_start" && isRecord(event.message)) {
        initialUsage = parseUsage(event.message.usage);
      }
      if (type === "content_block_start" && isRecord(event.content_block)) {
        const block = event.content_block;
        if (typeof event.index === "number") contentBlocks.set(event.index, { ...block });
        if (block.type === "tool_use" && typeof event.index === "number") {
          const tool = { id: String(block.id ?? ""), name: String(block.name ?? ""), input: block.input ?? {}, partialJson: "" };
          toolUses.set(event.index, tool);
          if (tool.id && tool.name) yield { type: "tool_call_delta", id: tool.id, name: tool.name, argumentsDelta: "" };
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
            yield { type: "tool_call_delta", id: tool.id, name: tool.name, argumentsDelta: delta.partial_json };
            const argsValue = parseCompleteToolArguments(tool.partialJson);
            if (argsValue && tool.id && tool.name && !readyToolUses.has(event.index)) {
              readyToolUses.add(event.index);
              yield { type: "tool_call_ready", id: tool.id, name: tool.name, arguments: argsValue };
            }
          }
        }
      } else if (type === "content_block_stop" && typeof event.index === "number") {
        const tool = toolUses.get(event.index);
        if (tool) {
          let args = tool.input;
          if (tool.partialJson) {
            try { args = JSON.parse(tool.partialJson); }
            catch (error) {
              throw new ProviderError("invalid_request", `Anthropic returned invalid tool input for '${tool.name}'.`, { cause: error });
            }
          }
          const block = contentBlocks.get(event.index);
          if (block) block.input = args;
          if (!tool.id || !tool.name) throw new ProviderError("invalid_request", "Anthropic returned an incomplete tool call.");
          yield { type: "tool_call", id: tool.id, name: tool.name, arguments: args };
          toolUses.delete(event.index);
          readyToolUses.delete(event.index);
        }
      } else if (type === "message_delta") {
        if (isRecord(event.delta) && typeof event.delta.stop_reason === "string") stopReason = event.delta.stop_reason;
        finalUsage = parseUsage(event.usage) ?? finalUsage;
      } else if (type === "message_stop") {
        completed = true;
        const usage = mergeUsageSnapshots(initialUsage, finalUsage);
        if (usage) yield { type: "usage", ...usage };
        yield {
          type: "done",
          stopReason: stopReason === "tool_use" ? "tool_use" : stopReason === "max_tokens" ? "max_tokens" : "end_turn",
          metadata: {
            vibeharnessAnthropicMessages: {
              model,
              providerId: this.id,
              endpoint,
              blocks: [...contentBlocks.entries()].sort(([l], [r]) => l - r).map(([, block]) => block),
            },
          },
        };
      }
    }
    if (!completed) throw new ProviderError("network", "Anthropic Messages stream ended before message_stop.");
  }

  async #fetchAuthorized(input: RequestInfo | URL, init: RequestInit): Promise<Response> {
    return fetchWithOAuthRecovery(this.#fetch, input, init, async (rejected) => {
      const current = await this.#store.read();
      if (current?.authMode !== "oauth" || !current.accessToken) return undefined;
      if (current.accessToken !== rejected) return current.accessToken;
      if (!current.refreshToken) return undefined;
      return (await this.#refreshOAuth(current)).accessToken;
    });
  }

  async #resolveAuth(): Promise<{ headers: Record<string, string> } | undefined> {
    const stored = await this.#store.read();
    if (stored?.authMode === "oauth" && stored.accessToken) {
      const active = stored.expiresAt && stored.expiresAt <= Date.now() + 60_000 && stored.refreshToken
        ? await this.#refreshOAuth(stored)
        : stored;
      return {
        headers: {
          authorization: `Bearer ${active.accessToken!}`,
          "anthropic-beta": oauthBetaHeader,
        },
      };
    }
    const apiKey = stored?.apiKey ?? process.env.ANTHROPIC_API_KEY?.trim();
    if (apiKey) return { headers: { "x-api-key": apiKey } };
    return undefined;
  }

  async #refreshOAuth(profile: StoredAnthropicProfile): Promise<StoredAnthropicProfile> {
    if (!this.#refreshInFlight) {
      this.#refreshInFlight = (async () => {
        const response = await this.#fetch(defaultTokenEndpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: profile.clientId ?? this.#clientId,
            refresh_token: profile.refreshToken!,
          }),
        });
        if (await isRevokedOAuthGrant(response)) {
          const current = await this.#store.read();
          if (current?.authMode === "oauth" && (current.refreshToken !== profile.refreshToken || current.accessToken !== profile.accessToken)) return current;
          if (current?.authMode === "oauth" && current.refreshToken === profile.refreshToken) {
            await this.#store.write({
              authMode: "api_key",
              ...(current.apiKey === undefined ? {} : { apiKey: current.apiKey }),
              ...(current.reasoningEffort === undefined ? {} : { reasoningEffort: current.reasoningEffort }),
              ...(current.clientId === undefined ? {} : { clientId: current.clientId }),
            });
          }
          throw new OAuthGrantRevokedError("The saved Anthropic grant is expired or revoked. Sign in again to reconnect.");
        }
        if (!response.ok) throw new Error(`Anthropic token refresh failed (${response.status}).`);
        const tokens = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
        if (!tokens.access_token) throw new Error("Anthropic refresh response omitted access_token.");
        const nextRefresh = tokens.refresh_token ?? profile.refreshToken;
        const current = await this.#store.read();
        if (current?.authMode !== "oauth") throw new Error("Anthropic was disconnected during token refresh.");
        if (current.refreshToken !== profile.refreshToken || current.accessToken !== profile.accessToken) return current;
        const updated: StoredAnthropicProfile = {
          ...current,
          accessToken: tokens.access_token,
          ...(nextRefresh === undefined ? {} : { refreshToken: nextRefresh }),
          expiresAt: Date.now() + (tokens.expires_in ?? 3_600) * 1_000,
        };
        await this.#store.write(updated);
        return updated;
      })().finally(() => { this.#refreshInFlight = undefined; });
    }
    return this.#refreshInFlight;
  }

  async #authorize(options: { state: string; challenge: string }): Promise<URL> {
    let resolveCallback: ((value: URL) => void) | undefined;
    let rejectCallback: ((reason: Error) => void) | undefined;
    const callbackPromise = new Promise<URL>((resolvePromise, reject) => {
      resolveCallback = resolvePromise;
      rejectCallback = reject;
    });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const callback = new URL(request.url);
        if (callback.pathname !== "/auth/callback") return new Response("Not found", { status: 404 });
        callback.searchParams.set("redirect_uri", `http://127.0.0.1:${server.port}/auth/callback`);
        resolveCallback?.(callback);
        return new Response("<main><h1>Anthropic connected</h1><p>You can close this window and return to VibeHarness.</p></main>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const redirectUri = `http://127.0.0.1:${server.port}/auth/callback`;
    const authorization = new URL(defaultAuthorizeEndpoint);
    authorization.search = new URLSearchParams({
      response_type: "code",
      client_id: this.#clientId,
      redirect_uri: redirectUri,
      scope: requestedScopes,
      state: options.state,
      code_challenge: options.challenge,
      code_challenge_method: "S256",
    }).toString();
    const timeout = setTimeout(() => rejectCallback?.(new Error("Anthropic sign-in expired before the browser returned.")), 180_000);
    try {
      await this.#openExternal(authorization.href);
      const callback = await callbackPromise;
      if (callback.searchParams.get("state") !== options.state) throw new Error("Anthropic sign-in state mismatch.");
      return callback;
    } finally {
      clearTimeout(timeout);
      server.stop(false);
    }
  }
}

export const anthropic = definePlugin<AnthropicConfig>({
  name: "@vibeharness/agent.anthropic",
  version: "0.1.0",
  configSchema,
  provides: [AnthropicModelToken],
}, (context) => {
  const implementation = new AnthropicProvider(context.config);
  const provider: AnthropicModelProvider = {
    id: implementation.id,
    getProfile: () => implementation.getProfile(),
    signIn: () => implementation.signIn(),
    signOut: () => implementation.signOut(),
    setApiKey: (apiKey) => implementation.setApiKey(apiKey),
    clearApiKey: () => implementation.clearApiKey(),
    updateReasoningSettings: (settings) => implementation.updateReasoningSettings(settings),
    listModels: () => implementation.listModels(),
    resolveModel: (modelId) => implementation.resolveModel(modelId),
    generate: (request, options) => implementation.generate(request, options),
  };
  context.provide(AnthropicModelToken, provider);
});
