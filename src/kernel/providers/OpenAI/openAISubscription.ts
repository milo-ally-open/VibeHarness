import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { openExternal } from "../../platform/module.js";
import {
  createServiceToken,
  definePlugin,
  CompactionUnavailableError,
  ProviderError,
  type ModelCompactionResult,
  type ModelEvent,
  type ModelInfo,
  type ModelProvider,
  type ModelRequest,
  type ModelRequestOptions,
  type Usage,
  type ServiceToken,
} from "@vibeharness/sdk";
import { z } from "zod";
import { toResponsesInput } from "./openAIResponses.js";
import { openAIWebSearch } from "./openAIWebSearch.js";
import { readSseEvents } from "../Stream/sse.js";
import { parseCompleteToolArguments } from "../Stream/toolArguments.js";
import {
  readProviderModelReasoningCapabilities,
  resolveModelReasoningCapabilities,
} from "../modelCapabilities.js";
import type { BuiltInAccountProfile } from "../builtInProvider.js";
import type { WebSearchOptions, WebSearchResult } from "../webSearch.js";

const configSchema = z.object({
  appName: z.string().min(1).default("VibeHarness"),
  credentialsPath: z.string().min(1).optional(),
});
type ChatGPTPlanConfig = z.infer<typeof configSchema>;
type OpenAIFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ExternalOpener = (url: string) => Promise<void> | void;

const authorizeEndpoint = "https://auth.openai.com/api/accounts/authorize";
const tokenEndpoint = "https://auth.openai.com/api/accounts/oauth/token";
const apiBaseUrl = "https://api.openai.com/v1";
const requiredPlanScope = "chatgpt.tokens.use.direct";
const requestedScopes = ["openid", "profile", "email", "offline_access", "resource.invoke", requiredPlanScope].join(" ");
const resource = `${apiBaseUrl}`;

function responseUsage(value: unknown): Usage | undefined {
  if (!isRecord(value)
    || typeof value.input_tokens !== "number"
    || typeof value.output_tokens !== "number") return undefined;

  const details = isRecord(value.input_tokens_details)
    ? value.input_tokens_details
    : undefined;
  const inputTokens = value.input_tokens;
  const cacheReadTokens = typeof details?.cached_tokens === "number"
    ? details.cached_tokens
    : 0;
  const cacheWriteTokens = typeof details?.cache_write_tokens === "number"
    ? details.cache_write_tokens
    : 0;
  return {
    inputTokens: Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens),
    outputTokens: value.output_tokens,
    ...(typeof details?.cached_tokens === "number" ? { cacheReadTokens } : {}),
    ...(typeof details?.cache_write_tokens === "number" ? { cacheWriteTokens } : {}),
  };
}

interface StoredProfile {
  readonly issuer?: string;
  readonly subject?: string;
  readonly email?: string;
  readonly clientId?: string;
  readonly idToken?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
  readonly scopes?: readonly string[];
  readonly hostId?: string;
  readonly apiKey?: string;
  readonly reasoningEffort?: string;
  readonly reasoningSummary?: "none" | "auto" | "concise" | "detailed";
}

export interface ChatGPTPlanAccount extends BuiltInAccountProfile {
  readonly subject?: string;
  readonly clientId?: string;
  readonly planUsageEnabled: boolean;
  readonly scopes: readonly string[];
  readonly reasoningSummary?: "none" | "auto" | "concise" | "detailed";
}

export interface ChatGPTPlanModelProvider extends ModelProvider {
  getProfile(): Promise<ChatGPTPlanAccount | undefined>;
  supportsWebSearch(): Promise<boolean>;
  searchWeb(model: string, query: string, options?: WebSearchOptions): Promise<WebSearchResult>;
  signIn(): Promise<ChatGPTPlanAccount>;
  signOut(): Promise<void>;
  setApiKey(apiKey: string): Promise<ChatGPTPlanAccount>;
  clearApiKey(): Promise<ChatGPTPlanAccount | undefined>;
  updateReasoningSettings(settings: {
    reasoningEffort: string;
    reasoningSummary?: "none" | "auto" | "concise" | "detailed";
  }): Promise<ChatGPTPlanAccount>;
}

export const OpenAISubscriptionModelToken: ServiceToken<ChatGPTPlanModelProvider> = createServiceToken("vibeharness.agent.model.openai-subscription");

interface OAuthTokenResponse {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly id_token?: string;
  readonly token_type?: string;
  readonly expires_in: number;
  readonly scope?: string;
}

interface JwtHeader {
  readonly alg?: string;
  readonly kid?: string;
}

interface JwtClaims {
  readonly iss?: string;
  readonly sub?: string;
  readonly aud?: string | readonly string[];
  readonly exp?: number;
  readonly nonce?: string;
  readonly email?: string;
  readonly azp?: string;
}

interface ModelCatalogPayload {
  readonly models?: readonly Record<string, unknown>[];
}

function readContextWindow(model: Readonly<Record<string, unknown>>): number | undefined {
  const value = model.context_window
    ?? model.contextWindow
    ?? model.input_token_limit
    ?? model.inputTokenLimit;
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value > 0
    && value <= 10_000_000
    ? value
    : undefined;
}

function base64Url(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

function decodeJwtPart<T>(encoded: string): T {
  return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
}

function toAccount(profile: StoredProfile | undefined): ChatGPTPlanAccount | undefined {
  const envKey = process.env.OPENAI_API_KEY?.trim();
  const hasOAuth = Boolean(profile?.accessToken && profile?.scopes?.includes(requiredPlanScope));
  const hasStoredKey = Boolean(profile?.apiKey);
  if (!hasOAuth && !hasStoredKey && !envKey) return undefined;
  const authMode: ChatGPTPlanAccount["authMode"] = hasOAuth
    ? "oauth"
    : hasStoredKey
      ? "api_key"
      : "env";
  return {
    connected: true,
    authMode,
    hasApiKey: hasStoredKey || Boolean(envKey),
    supportsOAuth: true,
    ...(profile?.email === undefined ? {} : { email: profile.email }),
    ...(profile?.subject === undefined ? {} : { subject: profile.subject }),
    ...(profile?.clientId === undefined ? {} : { clientId: profile.clientId }),
    scopes: profile?.scopes ?? [],
    planUsageEnabled: Boolean(profile?.scopes?.includes(requiredPlanScope)),
    ...(profile?.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: profile.reasoningEffort }),
    reasoningSummary: profile?.reasoningSummary ?? "none",
  };
}

function parseScopes(scope: string | undefined, fallback: readonly string[] = []): readonly string[] {
  if (!scope) return fallback;
  return [...new Set(scope.split(/\s+/).filter(Boolean))];
}

class ProtectedCredentialStore {
  constructor(readonly filePath: string) {}

  async read(): Promise<StoredProfile | undefined> {
    const file = Bun.file(this.filePath);
    if (!(await file.exists())) return undefined;
    const encrypted = await file.text();
    const plaintext = this.#decryptWithEnvironmentKey(encrypted);
    return JSON.parse(plaintext) as StoredProfile;
  }

  async write(profile: StoredProfile): Promise<void> {
    const plaintext = JSON.stringify(profile);
    const encrypted = this.#encryptWithEnvironmentKey(plaintext);
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, encrypted, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, this.filePath);
  }

  async clear(): Promise<void> {
    try {
      await unlink(this.filePath);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }

  #encryptWithEnvironmentKey(plaintext: string): string {
    const key = this.#environmentKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return [nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
  }

  #decryptWithEnvironmentKey(envelope: string): string {
    const [encodedNonce, encodedTag, encodedCiphertext] = envelope.split(".");
    if (!encodedNonce || !encodedTag || !encodedCiphertext) throw new Error("Credential file has an invalid encrypted envelope.");
    const decipher = createDecipheriv("aes-256-gcm", this.#environmentKey(), Buffer.from(encodedNonce, "base64url"));
    decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(encodedCiphertext, "base64url")), decipher.final()]).toString("utf8");
  }

  #environmentKey(): Buffer {
    const value = Bun.env.VIBEHARNESS_CREDENTIALS_KEY;
    if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) {
      throw new Error("Set VIBEHARNESS_CREDENTIALS_KEY to a 32-byte hex key to encrypt saved credentials.");
    }
    return Buffer.from(value, "hex");
  }
}

export class ChatGPTPlanProvider implements ChatGPTPlanModelProvider {
  readonly id = "openai-chatgpt-plan";
  readonly #store: ProtectedCredentialStore;
  readonly #hostIdPath: string;
  readonly #fetch: OpenAIFetch;
  readonly #openExternal: ExternalOpener;
  #refreshInFlight: Promise<StoredProfile> | undefined;
  #catalog: { readonly identity: string; readonly expiresAt: number; readonly models: Promise<readonly ModelInfo[]> } | undefined;
  #abortPendingSignIn: ((reason: Error) => void) | undefined;

  constructor(
    readonly appName: string,
    credentialsPath?: string,
    fetcher: OpenAIFetch = fetch,
    externalOpener: ExternalOpener = openExternal,
  ) {
    this.#fetch = fetcher;
    this.#openExternal = externalOpener;
    const localData = Bun.env.LOCALAPPDATA ?? resolve(homedir(), ".local", "share");
    this.#store = new ProtectedCredentialStore(resolve(credentialsPath ?? resolve(localData, "VibeHarness", "chatgpt-plan.enc")));
    this.#hostIdPath = `${this.#store.filePath}.host-id`;
  }

  async getProfile(): Promise<ChatGPTPlanAccount | undefined> {
    return toAccount(await this.#store.read());
  }

  async supportsWebSearch(): Promise<boolean> {
    return Boolean(await this.getProfile());
  }

  async signIn(): Promise<ChatGPTPlanAccount> {
    const previous = await this.#store.read();
    const hasActiveRegistration = Boolean(previous?.accessToken && previous?.refreshToken);
    const activeClientId = hasActiveRegistration ? previous?.clientId : undefined;
    const hostId = await this.#getHostId();
    const state = base64Url(randomBytes(32));
    const nonce = base64Url(randomBytes(32));
    const verifier = base64Url(randomBytes(48));
    const challenge = base64Url(createHash("sha256").update(verifier).digest());
    const callback = await this.#authorize({
      state,
      nonce,
      challenge,
      hostId,
      clientId: activeClientId ?? "dynamic_agent_client",
    });
    if (callback.searchParams.get("state") !== state) throw new Error("ChatGPT sign-in state did not match this authorization attempt.");
    const callbackError = callback.searchParams.get("error");
    if (callbackError) throw new Error(callback.searchParams.get("error_description") ?? `ChatGPT sign-in failed: ${callbackError}.`);
    const code = callback.searchParams.get("code");
    if (!code) throw new Error("ChatGPT sign-in callback did not contain an authorization code.");
    const callbackClientId = callback.searchParams.get("client_id") ?? activeClientId;
    if (!callbackClientId) throw new Error("ChatGPT did not return the issued client ID for the new registration.");
    if (activeClientId && callbackClientId !== activeClientId) throw new Error("ChatGPT returned a different client ID for this saved account.");

    const redirectUri = callback.searchParams.get("redirect_uri");
    if (!redirectUri) throw new Error("ChatGPT sign-in callback did not retain the loopback redirect URI.");
    const tokens = await this.#exchangeCode({ code, verifier, redirectUri, clientId: callbackClientId });
    if (!tokens.refresh_token) {
      throw new Error("ChatGPT did not return a new renewable session token. Sign in again and grant offline access.");
    }
    const scopes = parseScopes(tokens.scope ?? callback.searchParams.get("scope") ?? undefined);
    if (!scopes.includes(requiredPlanScope)) {
      throw new Error("The ChatGPT account did not grant the optional ChatGPT plan usage permission.");
    }
    if (!tokens.id_token) throw new Error("The ChatGPT token response did not include an ID token.");
    const identity = await this.#verifyIdToken(tokens.id_token, callbackClientId, nonce);
    if (hasActiveRegistration && previous?.subject && identity.subject !== previous.subject) {
      throw new Error("The selected ChatGPT account does not match the saved account registration.");
    }
    const profile: StoredProfile = {
      issuer: identity.issuer,
      subject: identity.subject,
      ...(identity.email === undefined ? {} : { email: identity.email }),
      clientId: callbackClientId,
      idToken: tokens.id_token,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: Date.now() + tokens.expires_in * 1_000,
      scopes,
      hostId,
    };
    if (!profile.refreshToken) throw new Error("ChatGPT did not return a renewable session token.");
    await this.#store.write({
      ...profile,
      ...(previous?.apiKey ? { apiKey: previous.apiKey } : {}),
      ...(previous?.reasoningEffort ? { reasoningEffort: previous.reasoningEffort } : {}),
      ...(previous?.reasoningSummary ? { reasoningSummary: previous.reasoningSummary } : {}),
    });
    return toAccount(profile)!;
  }

  async signOut(): Promise<void> {
    const profile = await this.#store.read();
    if (!profile) return;
    if (profile.refreshToken && profile.clientId) {
      const discoveryResponse = await this.#fetch("https://auth.openai.com/.well-known/openid-configuration");
      if (!discoveryResponse.ok) throw new Error(`Could not discover the ChatGPT revocation endpoint (${discoveryResponse.status}).`);
      const discovery = await discoveryResponse.json() as { revocation_endpoint?: string };
      if (!discovery.revocation_endpoint) throw new Error("ChatGPT did not publish a revocation endpoint.");
      const body = new URLSearchParams({ token: profile.refreshToken, token_type_hint: "refresh_token", client_id: profile.clientId });
      const response = await this.#fetch(discovery.revocation_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
      if (!response.ok) throw new Error(`ChatGPT session revocation failed (${response.status}); local credentials were retained.`);
    }
    if (profile.apiKey) {
      await this.#store.write({
        apiKey: profile.apiKey,
        ...(profile.reasoningEffort ? { reasoningEffort: profile.reasoningEffort } : {}),
        ...(profile.reasoningSummary ? { reasoningSummary: profile.reasoningSummary } : {}),
      });
    } else {
      await this.#store.clear();
    }
  }

  async setApiKey(apiKey: string): Promise<ChatGPTPlanAccount> {
    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error("OpenAI API key must not be empty.");
    const previous = await this.#store.read();
    const updated: StoredProfile = {
      ...(previous ?? {}),
      apiKey: trimmed,
    };
    await this.#store.write(updated);
    return toAccount(updated)!;
  }

  async clearApiKey(): Promise<ChatGPTPlanAccount | undefined> {
    const previous = await this.#store.read();
    if (!previous) return toAccount(undefined);
    const { apiKey: _removed, ...rest } = previous;
    if (rest.accessToken && rest.scopes?.includes(requiredPlanScope)) {
      await this.#store.write(rest);
      return toAccount(rest);
    }
    await this.#store.clear();
    return toAccount(undefined);
  }

  async updateReasoningSettings(settings: {
    reasoningEffort: string;
    reasoningSummary?: "none" | "auto" | "concise" | "detailed";
  }): Promise<ChatGPTPlanAccount> {
    const reasoningEffort = settings.reasoningEffort.trim();
    if (reasoningEffort.length > 50) {
      throw new Error("Reasoning effort must be 50 characters or fewer.");
    }
    const summary = settings.reasoningSummary ?? "none";
    if (!["none", "auto", "concise", "detailed"].includes(summary)) {
      throw new Error("Reasoning summary must be none, auto, concise, or detailed.");
    }
    const profile = await this.#store.read();
    const envKey = process.env.OPENAI_API_KEY?.trim();
    if (!profile && !envKey) throw new Error("Connect an OpenAI account or configure an API key before editing its model settings.");
    const { reasoningEffort: _previousEffort, ...profileWithoutEffort } = profile ?? {};
    const updated: StoredProfile = {
      ...profileWithoutEffort,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      reasoningSummary: summary,
    };
    await this.#store.write(updated);
    return toAccount(updated)!;
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    const auth = await this.#resolveAuth();
    // Catalog requests are shared by context sizing, model resolution and the
    // model picker. Never reuse a catalog across credential changes.
    const identity = createHash("sha256").update(auth.kind).update("\0").update(auth.token).digest("hex");
    const cached = this.#catalog;
    if (cached?.identity === identity && cached.expiresAt > Date.now()) return cached.models;
    const models = this.#loadModels(auth).catch((error: unknown) => {
      if (this.#catalog?.models === models) this.#catalog = undefined;
      throw error;
    });
    this.#catalog = { identity, expiresAt: Date.now() + 60_000, models };
    return models;
  }

  async #loadModels(auth: { kind: "oauth" | "api_key"; token: string }): Promise<readonly ModelInfo[]> {
    if (auth.kind === "api_key") {
      const response = await this.#fetch(`${apiBaseUrl}/models`, {
        headers: { authorization: `Bearer ${auth.token}` },
      });
      const payload = await this.#readApiResponse<{ readonly data?: readonly Record<string, unknown>[] }>(response);
      return (payload.data ?? [])
        .filter((model) => typeof model.id === "string" && /^(?:gpt-|o[134]\b|codex)/i.test(model.id))
        .map((model) => {
          const id = model.id as string;
          const contextWindow = readContextWindow(model);
          const capabilities = resolveModelReasoningCapabilities(id, readProviderModelReasoningCapabilities(model));
          return {
            id,
            displayName: typeof model.name === "string" ? model.name : id,
            provider: this.id,
            ...(contextWindow === undefined ? {} : { contextWindow }),
            vision: true,
            ...capabilities,
          };
        });
    }

    const response = await this.#fetch(`${apiBaseUrl}/models`, { headers: { authorization: `Bearer ${auth.token}` } });
    const payload = await this.#readApiResponse<ModelCatalogPayload>(response);
    return (payload.models ?? [])
      .filter((model) => model.visibility === "list" && typeof model.slug === "string")
      .map((model) => {
        const id = model.slug as string;
        const contextWindow = readContextWindow(model);
        const capabilities = resolveModelReasoningCapabilities(
          id,
          readProviderModelReasoningCapabilities(model),
        );
        return {
          id,
          displayName: typeof model.display_name === "string" ? model.display_name : id,
          provider: this.id,
          ...(contextWindow === undefined ? {} : { contextWindow }),
          vision: true,
          ...capabilities,
        };
      });
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    const model = (await this.listModels()).find((entry) => entry.id === modelId);
    if (!model) throw new Error(`Model '${modelId}' is not available to the connected ChatGPT account.`);
    return model;
  }

  async searchWeb(
    model: string,
    query: string,
    options: WebSearchOptions = {},
  ): Promise<WebSearchResult> {
    const auth = await this.#resolveAuth();
    return openAIWebSearch(
      auth.token,
      model,
      query,
      options,
      this.#fetch,
      (prompt) => [{ role: "user", content: prompt }],
    );
  }

  getCompactionReplayIdentity(modelId?: string): string | undefined {
    if (!modelId) return undefined;
    return `${this.id}\u0000${apiBaseUrl}/responses\u0000${modelId}`;
  }

  async *generate(request: ModelRequest, options: ModelRequestOptions = {}): AsyncIterable<ModelEvent> {
    const auth = await this.#resolveAuth();
    const profile = auth.profile;
    const model = request.model;
    if (!model) throw new Error("Select a model from the connected OpenAI account before generating a response.");
    const endpoint = `${apiBaseUrl}/responses`;
    const input = request.messages.flatMap((message) => toResponsesInput(message, {
      model,
      providerId: this.id,
      endpoint,
      vision: true,
    }));
    const body: Record<string, unknown> = {
      model,
      input,
      store: false,
      stream: true,
      ...(typeof request.metadata?.reasoningEffort === "string"
        ? request.metadata.reasoningEffort
          ? { reasoning: {
              effort: request.metadata.reasoningEffort,
              ...(profile?.reasoningSummary && profile.reasoningSummary !== "none"
                ? { summary: profile.reasoningSummary }
                : {}),
            } }
          : {}
        : profile?.reasoningEffort
        ? {
            reasoning: {
              effort: profile.reasoningEffort,
              ...(profile.reasoningSummary && profile.reasoningSummary !== "none"
                ? { summary: profile.reasoningSummary }
                : {}),
            },
          }
        : {}),
      ...(request.maxOutputTokens === undefined
        ? {}
        : { max_output_tokens: request.maxOutputTokens }),
      ...(request.instructions ? { instructions: request.instructions } : {}),
      ...(request.tools && request.tools.length > 0 ? {
        tools: request.tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description, parameters: tool.jsonSchema })),
      } : {}),
    };
    const response = await this.#fetch(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(body),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) {
      const kind = response.status === 408 ? "timeout"
        : response.status === 429 ? "rate_limit"
          : response.status >= 500 ? "server"
            : response.status === 401 || response.status === 403 ? "auth"
              : "invalid_request";
      throw new ProviderError(kind, await this.#apiError(response), { status: response.status });
    }
    if (!response.body) throw new Error("ChatGPT Responses API returned no event stream.");

    let completed = false;
    const functionItems = new Map<string, { callId: string; name: string; arguments: string }>();
    const readyItems = new Set<string>();
    const readyEvent = (
      itemId: string,
      item: { callId: string; name: string; arguments: string },
    ): ModelEvent | undefined => {
      if (readyItems.has(itemId)) return undefined;
      const argumentsValue = parseCompleteToolArguments(item.arguments);
      if (!argumentsValue) return undefined;
      readyItems.add(itemId);
      return {
        type: "tool_call_ready",
        id: item.callId,
        name: item.name,
        arguments: argumentsValue,
      };
    };
    const processEvent = (event: Record<string, unknown>): ModelEvent[] => {
      const type = event.type;
      if (type === "response.reasoning_summary_text.delta" && typeof event.delta === "string") {
        return [{ type: "reasoning_delta", text: event.delta }];
      }
      if (type === "response.output_text.delta" && typeof event.delta === "string") return [{ type: "text_delta", text: event.delta }];
      if (type === "response.output_item.added" && isFunctionCall(event.item)) {
        const item = event.item;
        const functionItem = {
          callId: item.call_id ?? item.id,
          name: item.name,
          arguments: typeof item.arguments === "string" ? item.arguments : "",
        };
        functionItems.set(item.id, functionItem);
        const events: ModelEvent[] = [{
          type: "tool_call_delta",
          id: item.call_id ?? item.id,
          name: item.name,
          argumentsDelta: typeof item.arguments === "string" ? item.arguments : "",
        }];
        const ready = readyEvent(item.id, functionItem);
        if (ready) events.push(ready);
        return events;
      }
      if (type === "response.function_call_arguments.delta" && typeof event.item_id === "string" && typeof event.delta === "string") {
        const item = functionItems.get(event.item_id);
        if (!item) return [];
        item.arguments += event.delta;
        const events: ModelEvent[] = [{
          type: "tool_call_delta",
          id: item.callId,
          name: item.name,
          argumentsDelta: event.delta,
        }];
        const ready = readyEvent(event.item_id, item);
        if (ready) events.push(ready);
        return events;
      }
      if (type === "response.output_item.done" && isFunctionCall(event.item)) {
        const item = event.item;
        const pending = functionItems.get(item.id);
        const encodedArguments = pending?.arguments || item.arguments || "{}";
        let args: unknown;
        try { args = JSON.parse(encodedArguments); }
        catch { throw new Error(`Model returned invalid JSON arguments for tool '${item.name}'.`); }
        functionItems.delete(item.id);
        readyItems.delete(item.id);
        return [{ type: "tool_call", id: pending?.callId ?? item.call_id ?? item.id, name: item.name, arguments: args }];
      }
      if (type === "response.completed") {
        completed = true;
        const usage = isRecord(event.response) && isRecord(event.response.usage) ? event.response.usage : undefined;
        const events: ModelEvent[] = [];
        const reportedUsage = responseUsage(usage);
        if (reportedUsage) events.push({ type: "usage", ...reportedUsage });
          const output = isRecord(event.response) && Array.isArray(event.response.output)
            ? event.response.output.filter(isRecord)
            : undefined;
          events.push({
            type: "done",
            ...(output === undefined ? {} : {
              metadata: {
                vibeharnessOpenAIResponses: {
                  model,
                  providerId: this.id,
                  endpoint,
                  items: output,
                },
              },
            }),
          });
        return events;
      }
      if (type === "response.incomplete"
        && isRecord(event.response)
        && isRecord(event.response.incomplete_details)
        && event.response.incomplete_details.reason === "max_output_tokens") {
        completed = true;
        const usage = isRecord(event.response.usage) ? event.response.usage : undefined;
        const events: ModelEvent[] = [];
        const reportedUsage = responseUsage(usage);
        if (reportedUsage) events.push({ type: "usage", ...reportedUsage });
        const output = Array.isArray(event.response.output)
          ? event.response.output.filter(isRecord)
          : undefined;
        events.push({
          type: "done",
          stopReason: "max_tokens",
          ...(output === undefined ? {} : {
            metadata: {
              vibeharnessOpenAIResponses: {
                model,
                providerId: this.id,
                endpoint,
                items: output,
              },
            },
          }),
        });
        return events;
      }
      if (type === "response.failed" || type === "response.incomplete" || type === "response.error" || type === "error") {
        const message = isRecord(event.response) && isRecord(event.response.error) && typeof event.response.error.message === "string"
          ? event.response.error.message
          : isRecord(event.error) && typeof event.error.message === "string" ? event.error.message : `ChatGPT response ended with ${String(type)}.`;
        throw new Error(message);
      }
      return [];
    };

    for await (const packetEvent of readSseEvents(response.body, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      isProgress: (candidate) => typeof candidate.type === "string"
        && candidate.type.endsWith(".delta")
        && typeof candidate.delta === "string",
    })) {
      for (const event of processEvent(packetEvent)) yield event;
    }
    if (!completed) {
      throw new ProviderError(
        "network",
        "ChatGPT Responses stream ended without a terminal response event.",
      );
    }
  }

  async compact(request: ModelRequest, options: ModelRequestOptions = {}): Promise<ModelCompactionResult> {
    const model = request.model;
    if (!model) throw new CompactionUnavailableError("Native compaction needs a selected OpenAI model.");
    const auth = await this.#resolveAuth();
    const responsesEndpoint = `${apiBaseUrl}/responses`;
    const body = {
      model,
      input: request.messages.flatMap((message) => toResponsesInput(message, {
        model,
        providerId: this.id,
        endpoint: responsesEndpoint,
        vision: true,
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
    };
    const response = await this.#fetch(`${apiBaseUrl}/responses/compact`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${auth.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      if (response.status === 401) {
        try {
          const payload: unknown = JSON.parse(detail);
          if (isRecord(payload) && isRecord(payload.error)
            && payload.error.type === "rejected_by_hardened_oauth_boundary"
            && payload.error.code === "hardened_oauth_rule_missing") {
            throw new CompactionUnavailableError(
              `OpenAI native compaction is unavailable for this credential (401): ${detail.slice(0, 500)}`,
            );
          }
        } catch (error) {
          if (error instanceof CompactionUnavailableError) throw error;
        }
      }
      if ([400, 404, 405, 501].includes(response.status)) {
        throw new CompactionUnavailableError(
          `OpenAI compact endpoint is unavailable (${response.status}): ${detail.slice(0, 500)}`,
        );
      }
      throw new Error(`OpenAI compaction failed (${response.status}): ${detail.slice(0, 1_000)}`);
    }
    const result = await response.json() as {
      output?: Array<Record<string, unknown>>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        input_tokens_details?: { cached_tokens?: number };
      };
    };
    const output = result.output ?? [];
    if (!output.some((item) => item.type === "compaction")) {
      throw new CompactionUnavailableError("OpenAI compact endpoint returned no compaction item.");
    }
    const usage = responseUsage(result.usage);
    return {
      messages: [{
        role: "assistant",
        content: "Earlier conversation context was compacted by OpenAI.",
        metadata: {
          vibeharnessOpenAICompaction: {
            model,
            providerId: this.id,
            endpoint: responsesEndpoint,
            items: output,
          },
        },
      }],
      ...(usage === undefined ? {} : { usage }),
    };
  }

  async #authorize(options: { state: string; nonce: string; challenge: string; hostId: string; clientId: string }): Promise<URL> {
    this.#abortPendingSignIn?.(new Error("Superseded by a newer ChatGPT sign-in attempt."));
    let resolveCallback: ((value: URL) => void) | undefined;
    let rejectCallback: ((reason: Error) => void) | undefined;
    const callbackPromise = new Promise<URL>((resolvePromise, reject) => {
      resolveCallback = resolvePromise;
      rejectCallback = reject;
    });
    const abortSignIn = (reason: Error) => {
      rejectCallback?.(reason);
    };
    this.#abortPendingSignIn = abortSignIn;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const callback = new URL(request.url);
        if (callback.pathname !== "/auth/callback") return new Response("Not found", { status: 404 });
        callback.searchParams.set("redirect_uri", `http://127.0.0.1:${server.port}/auth/callback`);
        resolveCallback?.(callback);
        return new Response("<main><h1>ChatGPT connected</h1><p>You can close this window and return to VibeHarness.</p></main>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const redirectUri = `http://127.0.0.1:${server.port}/auth/callback`;
    const authorization = new URL(authorizeEndpoint);
    authorization.search = new URLSearchParams({
      client_id: options.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: requestedScopes,
      resource,
      state: options.state,
      nonce: options.nonce,
      code_challenge_method: "S256",
      code_challenge: options.challenge,
      ext_agent_host_id: options.hostId,
      ...(options.clientId === "dynamic_agent_client" ? { agent_name_hint: this.appName } : {}),
    }).toString();
    const timeout = setTimeout(() => rejectCallback?.(new Error("ChatGPT sign-in expired before the browser returned.")), 180_000);
    try {
      console.info("Opening the browser for Sign in with ChatGPT…");
      await this.#openExternal(authorization.href);
      const callback = await callbackPromise;
      if (callback.searchParams.get("state") !== options.state) throw new Error("ChatGPT sign-in state did not match this authorization attempt.");
      const issuedClientId = callback.searchParams.get("client_id");
      if (options.clientId === "dynamic_agent_client" && !issuedClientId) throw new Error("ChatGPT did not return an issued client ID for the new registration.");
      if (options.clientId !== "dynamic_agent_client" && issuedClientId && issuedClientId !== options.clientId) throw new Error("ChatGPT returned a different issued client ID.");
      return callback;
    } finally {
      if (this.#abortPendingSignIn === abortSignIn) this.#abortPendingSignIn = undefined;
      clearTimeout(timeout);
      // Let the callback response finish before closing the loopback listener.
      server.stop(false);
    }
  }

  async #exchangeCode(options: { code: string; verifier: string; redirectUri: string; clientId: string }): Promise<OAuthTokenResponse> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: options.clientId,
      code: options.code,
      code_verifier: options.verifier,
      redirect_uri: options.redirectUri,
      resource,
    });
    const response = await this.#fetch(tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    return this.#readApiResponse<OAuthTokenResponse>(response);
  }

  async #verifyIdToken(token: string, clientId: string, nonce: string): Promise<{ issuer: string; subject: string; email?: string }> {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("ChatGPT returned a malformed ID token.");
    const header = decodeJwtPart<JwtHeader>(parts[0] ?? "");
    const claims = decodeJwtPart<JwtClaims>(parts[1] ?? "");
    if (header.alg !== "RS256" || !header.kid) throw new Error("ChatGPT ID token uses an unsupported signing key.");
    const jwksResponse = await this.#fetch("https://auth.openai.com/.well-known/jwks.json");
    if (!jwksResponse.ok) throw new Error(`Could not load OpenAI signing keys (${jwksResponse.status}).`);
    const jwks = await jwksResponse.json() as { keys?: JsonWebKey[] };
    const jwk = jwks.keys?.find((key) => (key as JsonWebKey & { kid?: string }).kid === header.kid);
    if (!jwk) throw new Error("The ChatGPT ID token signing key was not found in the published JWKS.");
    const publicKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, Buffer.from(parts[2] ?? "", "base64url"), Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"));
    const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud ?? [];
    if (!valid || claims.iss !== "https://auth.openai.com" || !audiences.includes(clientId) || claims.nonce !== nonce || !claims.sub || (claims.exp ?? 0) < Math.floor(Date.now() / 1_000) - 60) {
      throw new Error("ChatGPT ID token signature or required identity claims did not validate.");
    }
    if (audiences.length > 1 && claims.azp !== clientId) throw new Error("ChatGPT ID token authorized-party claim did not match the issued client ID.");
    return { issuer: claims.iss, subject: claims.sub, ...(claims.email === undefined ? {} : { email: claims.email }) };
  }

  async #resolveAuth(): Promise<{ kind: "oauth" | "api_key"; token: string; profile?: StoredProfile }> {
    const stored = await this.#store.read();
    if (stored?.accessToken && stored?.scopes?.includes(requiredPlanScope)) {
      const active = (stored.expiresAt ?? 0) > Date.now() + 60_000
        ? stored
        : await this.#refreshProfile(stored);
      return { kind: "oauth", token: active.accessToken!, profile: active };
    }
    const apiKey = stored?.apiKey ?? process.env.OPENAI_API_KEY?.trim();
    if (apiKey) return { kind: "api_key", token: apiKey, ...(stored ? { profile: stored } : {}) };
    throw new Error("Connect a ChatGPT account or configure an OpenAI API key first.");
  }

  async #refreshProfile(profile: StoredProfile): Promise<StoredProfile> {
    if (!this.#refreshInFlight) {
      this.#refreshInFlight = this.#refresh(profile).finally(() => { this.#refreshInFlight = undefined; });
    }
    return this.#refreshInFlight;
  }

  async #refresh(profile: StoredProfile): Promise<StoredProfile> {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: profile.clientId ?? "dynamic_agent_client",
      refresh_token: profile.refreshToken ?? "",
      resource,
    });
    let tokens: OAuthTokenResponse;
    try {
      const response = await this.#fetch(tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      tokens = await this.#readApiResponse<OAuthTokenResponse>(response);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/invalid_grant/i.test(message)) throw error;
      // A revoked refresh token must not keep the UI in a false "connected" state.
      // Keep the client/account binding so a fresh login can reauthorize the same account.
      await this.#store.write({
        ...(profile.issuer === undefined ? {} : { issuer: profile.issuer }),
        ...(profile.subject === undefined ? {} : { subject: profile.subject }),
        ...(profile.email === undefined ? {} : { email: profile.email }),
        ...(profile.clientId === undefined ? {} : { clientId: profile.clientId }),
        ...(profile.hostId === undefined ? {} : { hostId: profile.hostId }),
        ...(profile.apiKey === undefined ? {} : { apiKey: profile.apiKey }),
        ...(profile.reasoningEffort === undefined ? {} : { reasoningEffort: profile.reasoningEffort }),
        ...(profile.reasoningSummary === undefined ? {} : { reasoningSummary: profile.reasoningSummary }),
      });
      throw new Error("The saved ChatGPT grant is expired or revoked. Sign in again to reconnect.", { cause: error });
    }
    const refreshed: StoredProfile = {
      ...profile,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? profile.refreshToken ?? "",
      expiresAt: Date.now() + tokens.expires_in * 1_000,
      scopes: parseScopes(tokens.scope, profile.scopes ?? []),
    };
    if (!refreshed.scopes?.includes(requiredPlanScope)) throw new Error("The refreshed ChatGPT grant no longer includes ChatGPT plan usage permission.");
    await this.#store.write(refreshed);
    return refreshed;
  }

  async #getHostId(): Promise<string> {
    try {
      return (await readFile(this.#hostIdPath, "utf8")).trim();
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    const hostId = `urn:uuid:${randomUUID()}`;
    await mkdir(dirname(this.#hostIdPath), { recursive: true });
    await writeFile(this.#hostIdPath, hostId, { encoding: "utf8", mode: 0o600 });
    return hostId;
  }

  async #readApiResponse<T>(response: Response): Promise<T> {
    if (!response.ok) throw new Error(await this.#apiError(response));
    return await response.json() as T;
  }

  async #apiError(response: Response): Promise<string> {
    const body = await response.text();
    const requestId = response.headers.get("x-request-id");
    let detail = "";
    try {
      const parsed = JSON.parse(body) as {
        detail?: string;
        message?: string;
        error?: string | { code?: string; message?: string; param?: string };
      };
      const error = typeof parsed.error === "string" ? undefined : parsed.error;
      const message = typeof parsed.error === "string"
        ? parsed.error
        : error?.message ?? parsed.detail ?? parsed.message;
      const code = error?.code;
      const parameter = error?.param;
      detail = [code, message, parameter ? `parameter: ${parameter}` : undefined]
        .filter(Boolean)
        .join("; ");
    } catch {
      detail = body.trim().slice(0, 500);
    }
    return `OpenAI request failed (${response.status})`
      + `${detail ? `: ${detail}` : ""}`
      + `${requestId ? ` (request ID: ${requestId})` : ""}`;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFunctionCall(value: unknown): value is { readonly id: string; readonly call_id?: string; readonly name: string; readonly arguments?: string } {
  return isRecord(value) && value.type === "function_call" && typeof value.id === "string" && typeof value.name === "string";
}

export const openAISubscription = definePlugin<ChatGPTPlanConfig>({
  name: "@vibeharness/agent.openai-subscription",
  version: "0.1.0",
  configSchema,
  provides: [OpenAISubscriptionModelToken],
}, (context) => {
  const implementation = new ChatGPTPlanProvider(context.config.appName, context.config.credentialsPath);
  const provider: ChatGPTPlanModelProvider = {
    id: implementation.id,
    getProfile: () => withOperation(() => implementation.getProfile()),
    supportsWebSearch: () => withOperation(() => implementation.supportsWebSearch()),
    signIn: () => withOperation(() => implementation.signIn()),
    signOut: () => withOperation(() => implementation.signOut()),
    setApiKey: (apiKey) => withOperation(() => implementation.setApiKey(apiKey)),
    clearApiKey: () => withOperation(() => implementation.clearApiKey()),
    updateReasoningSettings: (settings) =>
      withOperation(() => implementation.updateReasoningSettings(settings)),
    listModels: () => withOperation(() => implementation.listModels()),
    resolveModel: (modelId) => withOperation(() => implementation.resolveModel(modelId)),
    searchWeb: (model, query, options) =>
      withOperation(() => implementation.searchWeb(model, query, options)),
    compact: (request, options) => withOperation(() => implementation.compact(request, options)),
    async *generate(request, options) {
      const release = context.acquireOperation();
      try {
        yield* implementation.generate(request, options);
      } finally {
        release();
      }
    },
  };
  function withOperation<T>(operation: () => Promise<T>): Promise<T> {
    const release = context.acquireOperation();
    return operation().finally(release);
  }
  context.provide(OpenAISubscriptionModelToken, provider);
});
