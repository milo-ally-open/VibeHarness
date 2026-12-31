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
import { readProviderTokenLimit, resolveModelReasoningCapabilities } from "../modelCapabilities.js";
import { fetchWithOAuthRecovery, isRevokedOAuthGrant, OAuthGrantRevokedError } from "../oauthRefresh.js";
import {
  EncryptedJsonStore,
  type BuiltInAccountProfile,
} from "../builtInProvider.js";
import { readSseEvents } from "../Stream/sse.js";
import { providerResponseError, providerStreamError } from "../Stream/providerStreamError.js";
import { normalizeInclusiveInputUsage, readTokenCount, sumTokenCounts } from "../usage.js";

const configSchema = z.object({
  appName: z.string().min(1).default("VibeHarness"),
  credentialsPath: z.string().min(1).optional(),
  baseUrl: z.string().url().default("https://generativelanguage.googleapis.com/v1beta"),
  clientId: z.string().min(1).optional(),
  clientSecret: z.string().min(1).optional(),
});

type GoogleConfig = z.infer<typeof configSchema>;
type GoogleFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ExternalOpener = (url: string) => Promise<void> | void;

const googleAuthorizeEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const googleTokenEndpoint = "https://oauth2.googleapis.com/token";
const googleRevokeEndpoint = "https://oauth2.googleapis.com/revoke";
const googleCodeAssistBaseUrl = "https://cloudcode-pa.googleapis.com/v1internal";
const googleDefaultClientId = "681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com";
const googleDefaultScopes = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cloud-platform",
].join(" ");

const NON_AGENT_GEMINI_PATTERN = /nano\s*banana|image|imagen|veo|transcribe|tts|audio|speech|\blive\b|\bomni\b|robotics|computer[-_ ]?use|embedding|aqa|bisheng|learnlm|lite\b/i;
const LATEST_AGENT_GEMINI_PATTERN = /\bgemini[-_ ]?4[-_ ]?(?:carbon|hydrogen|neon|helium)\b/i;

function isAgentCapableGeminiModel(id: string, displayName: string): boolean {
  const combined = `${id} ${displayName}`;
  if (!combined.toLowerCase().includes("gemini")) return false;
  if (NON_AGENT_GEMINI_PATTERN.test(combined)) return false;
  return LATEST_AGENT_GEMINI_PATTERN.test(combined);
}

const BUILTIN_GEMINI_MODELS: ReadonlyArray<{
  readonly id: string;
  readonly displayName: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
}> = [
  { id: "gemini-4-carbon", displayName: "Gemini 4 Carbon", contextWindow: 2_000_000, maxOutputTokens: 65_536 },
  { id: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", contextWindow: 1_000_000, maxOutputTokens: 65_536 },
  { id: "gemini-4-neon", displayName: "Gemini 4 Neon", contextWindow: 2_000_000, maxOutputTokens: 65_536 },
  { id: "gemini-4-helium", displayName: "Gemini 4 Helium", contextWindow: 2_000_000, maxOutputTokens: 65_536 },
];

interface StoredGoogleProfile {
  readonly authMode: "oauth" | "api_key";
  readonly apiKey?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
  readonly clientId?: string;
  readonly email?: string;
  readonly projectId?: string;
  readonly reasoningEffort?: string;
}

export interface GoogleAccountProfile extends BuiltInAccountProfile {}

export interface GoogleModelProvider extends ModelProvider {
  getProfile(): Promise<GoogleAccountProfile>;
  signIn(): Promise<GoogleAccountProfile>;
  signOut(): Promise<void>;
  setApiKey(apiKey: string): Promise<GoogleAccountProfile>;
  clearApiKey(): Promise<GoogleAccountProfile>;
  updateReasoningSettings(settings: { reasoningEffort: string }): Promise<GoogleAccountProfile>;
}

export const GoogleModelToken: ServiceToken<GoogleModelProvider> = createServiceToken(
  "vibeharness.agent.model.google",
);

class EncryptedGoogleStore {
  constructor(readonly filePath: string) {}

  async read(): Promise<StoredGoogleProfile | undefined> {
    try {
      const encrypted = await readFile(this.filePath, "utf8");
      const [encodedNonce, encodedTag, encodedCiphertext] = encrypted.split(".");
      if (!encodedNonce || !encodedTag || !encodedCiphertext) {
        throw new Error("Google credential file has an invalid encrypted envelope.");
      }
      const decipher = createDecipheriv("aes-256-gcm", this.#key(), Buffer.from(encodedNonce, "base64url"));
      decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(encodedCiphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
      return JSON.parse(plaintext) as StoredGoogleProfile;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  async write(profile: StoredGoogleProfile): Promise<void> {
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
      throw new Error("Set VIBEHARNESS_CREDENTIALS_KEY to a 32-byte hex key to encrypt Google credentials.");
    }
    return Buffer.from(value, "hex");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function envGoogleApiKey(): string | undefined {
  return process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || undefined;
}

function toAccountProfile(stored: StoredGoogleProfile | undefined): GoogleAccountProfile {
  const envKey = envGoogleApiKey();
  const hasStoredKey = Boolean(stored?.apiKey);
  const hasOAuth = stored?.authMode === "oauth" && Boolean(stored.accessToken);
  const authMode: GoogleAccountProfile["authMode"] = hasOAuth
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

function decodeEmailFromIdToken(idToken: string | undefined): string | undefined {
  if (!idToken) return undefined;
  const parts = idToken.split(".");
  if (parts.length !== 3) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as { email?: unknown };
    return typeof claims.email === "string" ? claims.email : undefined;
  } catch {
    return undefined;
  }
}

function toGeminiContents(messages: readonly ConversationMessage[]): {
  systemParts: Array<{ text: string }>;
  contents: Array<{ role: "user" | "model"; parts: Record<string, unknown>[] }>;
} {
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: "user" | "model"; parts: Record<string, unknown>[] }> = [];
  const callNamesById = new Map<string, string>();

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (message.role === "system" || message.role === "developer") {
      if (message.content.trim()) systemParts.push({ text: message.content });
      continue;
    }

    if (message.role === "tool") {
      const parts: Record<string, unknown>[] = [];
      while (index < messages.length && messages[index]?.role === "tool") {
        const result = messages[index]!;
        const name = result.name ?? (result.toolCallId ? callNamesById.get(result.toolCallId) : undefined) ?? "tool";
        parts.push({
          functionResponse: {
            name,
            response: result.isError ? { error: result.content } : { output: result.content },
          },
        });
        for (const image of result.images ?? []) {
          parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
        }
        index += 1;
      }
      index -= 1;
      contents.push({ role: "user", parts });
      continue;
    }

    const parts: Record<string, unknown>[] = [];
    if (message.content) parts.push({ text: message.content });
    for (const image of message.images ?? []) {
      parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
    }
    const signatures = isRecord(message.metadata?.vibeharnessGeminiThoughtSignatures)
      ? message.metadata.vibeharnessGeminiThoughtSignatures as Record<string, unknown>
      : undefined;
    for (const call of message.toolCalls ?? []) {
      callNamesById.set(call.id, call.name);
      const signature = signatures?.[call.id];
      parts.push({
        functionCall: {
          name: call.name,
          args: isRecord(call.arguments) ? call.arguments : {},
        },
        ...(typeof signature === "string" ? { thoughtSignature: signature } : {}),
      });
    }
    if (parts.length > 0) {
      contents.push({ role: message.role === "assistant" ? "model" : "user", parts });
    }
  }
  return { systemParts, contents };
}

function buildThinkingConfig(model: string, effort: string | undefined): Record<string, unknown> | undefined {
  if (!effort) return undefined;
  const normalized = effort.trim().toLowerCase();
  if (/^gemini[-_ ]?2\.5\b/i.test(model)) {
    const budget = normalized === "low"
      ? 2_048
      : normalized === "medium"
        ? 8_192
        : 24_576;
    return { thinkingBudget: budget, includeThoughts: true };
  }
  return {
    thinkingLevel: normalized.toUpperCase(),
    includeThoughts: true,
  };
}

function parseUsage(value: unknown): Usage | undefined {
  if (!isRecord(value)) return undefined;
  const candidateTokens = readTokenCount(value.candidatesTokenCount) ?? 0;
  const thoughtTokens = readTokenCount(value.thoughtsTokenCount) ?? 0;
  return {
    ...normalizeInclusiveInputUsage(value.promptTokenCount, value.cachedContentTokenCount),
    outputTokens: sumTokenCounts(candidateTokens, thoughtTokens),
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

export class GoogleProvider implements GoogleModelProvider {
  readonly id = "google";
  readonly #store: EncryptedJsonStore<StoredGoogleProfile>;
  readonly #baseUrl: string;
  readonly #clientId: string;
  readonly #clientSecret: string | undefined;
  readonly #fetch: GoogleFetch;
  readonly #openExternal: ExternalOpener;
  #refreshInFlight: Promise<StoredGoogleProfile> | undefined;
  #catalogCache: { readonly expiresAt: number; readonly models: readonly ModelInfo[] } | undefined;

  constructor(
    config: Partial<GoogleConfig> = {},
    fetcher: GoogleFetch = fetch,
    externalOpener: ExternalOpener = openExternal,
  ) {
    const parsed = configSchema.parse(config);
    const localData = process.env.LOCALAPPDATA ?? resolve(homedir(), ".local", "share");
    this.#store = new EncryptedJsonStore<StoredGoogleProfile>(
      resolve(parsed.credentialsPath ?? resolve(localData, "VibeHarness", "google.enc")),
      "Google",
      false,
    );
    this.#baseUrl = parsed.baseUrl.replace(/\/+$/, "");
    this.#clientId = parsed.clientId ?? process.env.VIBEHARNESS_GOOGLE_CLIENT_ID ?? googleDefaultClientId;
    this.#clientSecret = parsed.clientSecret ?? process.env.VIBEHARNESS_GOOGLE_CLIENT_SECRET;
    this.#fetch = fetcher;
    this.#openExternal = externalOpener;
  }

  async getProfile(): Promise<GoogleAccountProfile> {
    return toAccountProfile(await this.#store.read());
  }

  async signIn(): Promise<GoogleAccountProfile> {
    if (this.#clientId === googleDefaultClientId && !this.#clientSecret) {
      throw new Error(
        "Google 已停止旧版内置 OAuth 客户端的个人免费版访问。请点击下方「获取 API Key」（https://aistudio.google.com/apikey）申请 AIza... 密钥并保存；企业/自建 OAuth 请配置 VIBEHARNESS_GOOGLE_CLIENT_ID 与 VIBEHARNESS_GOOGLE_CLIENT_SECRET。",
      );
    }
    const previous = await this.#store.read();
    const state = base64Url(randomBytes(32));
    const verifier = base64Url(randomBytes(48));
    const challenge = base64Url(createHash("sha256").update(verifier).digest());
    const callback = await this.#authorize({ state, challenge });
    const error = callback.searchParams.get("error");
    if (error) throw new Error(callback.searchParams.get("error_description") ?? `Google sign-in failed: ${error}.`);
    const code = callback.searchParams.get("code");
    const redirectUri = callback.searchParams.get("redirect_uri");
    if (!code || !redirectUri) throw new Error("Google sign-in callback did not contain an authorization code.");

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: this.#clientId,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      ...(this.#clientSecret ? { client_secret: this.#clientSecret } : {}),
    });
    const response = await this.#fetch(googleTokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      throw new Error(`Google token exchange failed (${response.status}): ${(await response.text()).slice(0, 400)}`);
    }
    const tokens = await response.json() as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      id_token?: string;
    };
    if (!tokens.access_token) throw new Error("Google token response did not include an access token.");
    const email = decodeEmailFromIdToken(tokens.id_token) ?? previous?.email;
    const next: StoredGoogleProfile = {
      authMode: "oauth",
      ...(previous?.apiKey ? { apiKey: previous.apiKey } : {}),
      ...(previous?.reasoningEffort ? { reasoningEffort: previous.reasoningEffort } : {}),
      accessToken: tokens.access_token,
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : previous?.refreshToken ? { refreshToken: previous.refreshToken } : {}),
      expiresAt: Date.now() + (tokens.expires_in ?? 3_600) * 1_000,
      clientId: this.#clientId,
      ...(email ? { email } : {}),
    };
    await this.#store.write(next);
    this.#catalogCache = undefined;
    return toAccountProfile(next);
  }

  async signOut(): Promise<void> {
    const stored = await this.#store.read();
    if (!stored) return;
    if (stored.refreshToken) {
      await this.#fetch(`${googleRevokeEndpoint}?token=${encodeURIComponent(stored.refreshToken)}`, {
        method: "POST",
      }).catch(() => undefined);
    }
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

  async setApiKey(apiKey: string): Promise<GoogleAccountProfile> {
    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error("Gemini API key must not be empty.");
    const previous = await this.#store.read();
    const next: StoredGoogleProfile = {
      authMode: "api_key",
      apiKey: trimmed,
      ...(previous?.reasoningEffort ? { reasoningEffort: previous.reasoningEffort } : {}),
    };
    await this.#store.write(next);
    this.#catalogCache = undefined;
    return toAccountProfile(next);
  }

  async clearApiKey(): Promise<GoogleAccountProfile> {
    const previous = await this.#store.read();
    if (!previous) return toAccountProfile(undefined);
    if (previous.accessToken) {
      const next: StoredGoogleProfile = {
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

  async updateReasoningSettings(settings: { reasoningEffort: string }): Promise<GoogleAccountProfile> {
    const reasoningEffort = settings.reasoningEffort.trim();
    if (reasoningEffort.length > 50) throw new Error("Reasoning effort must be 50 characters or fewer.");
    const previous = await this.#store.read();
    const next: StoredGoogleProfile = {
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
    if (auth.kind === "api_key") {
      try {
        const response = await this.#fetch(`${this.#baseUrl}/models?pageSize=100`, {
          headers: auth.headers,
        });
        if (response.status === 401 || response.status === 403) {
          throw providerError(response.status, `Google model access denied (${response.status}). Check the API key and project permissions.`);
        }
        if (response.ok) {
          const payload = await response.json() as { models?: Array<Record<string, unknown>> };
          models = (payload.models ?? []).flatMap((entry) => {
            if (typeof entry.name !== "string") return [];
            const id = entry.name.replace(/^models\//u, "");
            const displayName = typeof entry.displayName === "string" ? entry.displayName : id;
            if (!isAgentCapableGeminiModel(id, displayName)) return [];
            const methods = Array.isArray(entry.supportedGenerationMethods) ? entry.supportedGenerationMethods : [];
            if (methods.length > 0 && !methods.includes("generateContent")) return [];
            const curated = BUILTIN_GEMINI_MODELS.find((model) => model.id === id);
            const contextWindow = readProviderTokenLimit(entry.inputTokenLimit) ?? curated?.contextWindow;
            const maxOutputTokens = readProviderTokenLimit(entry.outputTokenLimit) ?? curated?.maxOutputTokens;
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
        if (error instanceof ProviderError && error.kind === "auth") throw error;
        // Fall back to curated Gemini model catalog when /models is unreachable.
      }
    }

    if (models.length === 0) {
      models = BUILTIN_GEMINI_MODELS.map((entry) => ({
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
      supportsTools: true,
      vision: true,
      ...resolveModelReasoningCapabilities(modelId),
    };
  }

  async *generate(request: ModelRequest, options: ModelRequestOptions = {}): AsyncIterable<ModelEvent> {
    const auth = await this.#resolveAuth();
    if (!auth) throw new ProviderError("auth", "Connect a Google account or configure a Gemini API key first.");
    const model = request.model ?? BUILTIN_GEMINI_MODELS[0]!.id;
    const mapped = toGeminiContents(request.messages);
    const systemParts = [
      ...(request.instructions?.trim() ? [{ text: request.instructions }] : []),
      ...mapped.systemParts,
    ];
    const stored = await this.#store.read();
    const reasoningEffort = typeof request.metadata?.reasoningEffort === "string"
      ? request.metadata.reasoningEffort
      : stored?.reasoningEffort;
    const thinkingConfig = buildThinkingConfig(model, reasoningEffort);

    const innerRequest: Record<string, unknown> = {
      contents: mapped.contents,
      ...(systemParts.length ? { systemInstruction: { parts: systemParts } } : {}),
      ...(request.tools?.length ? {
        tools: [{
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parametersJsonSchema: tool.jsonSchema,
          })),
        }],
      } : {}),
      generationConfig: {
        ...(request.maxOutputTokens === undefined ? {} : { maxOutputTokens: request.maxOutputTokens }),
        ...(thinkingConfig ? { thinkingConfig } : {}),
      },
    };

    const useCodeAssist = auth.kind === "oauth"
      && !process.env.VIBEHARNESS_GOOGLE_SCOPES?.includes("generative-language");
    const projectId = useCodeAssist ? await this.#resolveCodeAssistProject(auth.headers, stored) : undefined;
    const endpoint = useCodeAssist
      ? `${googleCodeAssistBaseUrl}:streamGenerateContent?alt=sse`
      : `${this.#baseUrl}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const body: Record<string, unknown> = useCodeAssist
      ? {
          model,
          ...(projectId ? { project: projectId } : {}),
          request: innerRequest,
        }
      : innerRequest;

    const response = await this.#fetchAuthorized(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...auth.headers,
      },
      body: JSON.stringify(body),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      const prefix = `Google Gemini request failed (${response.status}, model=${model}, project=${projectId ?? "none"})`;
      const normalized = providerResponseError(
        "google",
        response.status,
        detail,
        prefix,
      );
      const message = normalized.message.startsWith(prefix) ? normalized.message : `${prefix}: ${normalized.message}`;
      throw new ProviderError(normalized.kind, message, {
        ...(normalized.status === undefined ? {} : { status: normalized.status }),
      });
    }
    if (!response.body) throw new ProviderError("network", "Google Gemini returned no event stream.");

    let lastUsage: Usage | undefined;
    let finishReason: string | undefined;
    const thoughtSignatures: Record<string, string> = {};

    for await (const event of readSseEvents(response.body, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      isProgress: (candidate) => Array.isArray(candidate.candidates)
        || (isRecord(candidate.response) && Array.isArray(candidate.response.candidates)),
    })) {
      if (isRecord(event.error)) {
        throw providerStreamError("google", event.error, "Google Gemini stream failed.");
      }
      const payload = isRecord(event.response) ? event.response : event;
      const usage = parseUsage(payload.usageMetadata);
      if (usage) lastUsage = usage;
      const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
      const first = isRecord(candidates[0]) ? candidates[0] : undefined;
      if (!first) continue;
      if (typeof first.finishReason === "string") finishReason = first.finishReason;
      const content = isRecord(first.content) ? first.content : undefined;
      const parts = Array.isArray(content?.parts) ? content.parts : [];
      for (const rawPart of parts) {
        if (!isRecord(rawPart)) continue;
        if (typeof rawPart.text === "string" && rawPart.text.length > 0) {
          if (rawPart.thought === true) {
            yield { type: "reasoning_delta", text: rawPart.text };
          } else {
            yield { type: "text_delta", text: rawPart.text };
          }
        }
        if (isRecord(rawPart.functionCall) && typeof rawPart.functionCall.name === "string") {
          const callId = `gemini-call-${randomUUID()}`;
          if (typeof rawPart.thoughtSignature === "string") {
            thoughtSignatures[callId] = rawPart.thoughtSignature;
          }
          yield {
            type: "tool_call",
            id: callId,
            name: rawPart.functionCall.name,
            arguments: isRecord(rawPart.functionCall.args) ? rawPart.functionCall.args : {},
          };
        }
      }
    }

    if (lastUsage) yield { type: "usage", ...lastUsage };
    yield {
      type: "done",
      stopReason: finishReason === "MAX_TOKENS" ? "max_tokens" : "end_turn",
      ...(Object.keys(thoughtSignatures).length > 0
        ? { metadata: { vibeharnessGeminiThoughtSignatures: thoughtSignatures } }
        : {}),
    };
  }

  async #resolveCodeAssistProject(
    headers: Record<string, string>,
    stored: StoredGoogleProfile | undefined,
  ): Promise<string | undefined> {
    const envProject = process.env.GOOGLE_CLOUD_PROJECT?.trim() || process.env.GOOGLE_CLOUD_PROJECT_ID?.trim();
    if (envProject) return envProject;
    if (stored?.projectId) return stored.projectId;
    const metadata = { ideType: "IDE_UNSPECIFIED", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" };
    const extractProjectId = (value: unknown): string | undefined => {
      if (typeof value === "string" && value.trim()) return value.trim();
      if (isRecord(value) && typeof value.id === "string" && value.id.trim()) return value.id.trim();
      return undefined;
    };
    const response = await this.#fetchAuthorized(`${googleCodeAssistBaseUrl}:loadCodeAssist`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ metadata }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw providerError(response.status, `Google Code Assist loadCodeAssist failed (${response.status}): ${detail.slice(0, 600)}`);
    }
    const payload = await response.json() as {
      cloudaicompanionProject?: unknown;
      currentTier?: { id?: unknown };
      allowedTiers?: Array<{ id?: unknown; isDefault?: unknown }>;
      ineligibleTiers?: Array<{ reasonCode?: unknown; reasonMessage?: unknown; tierId?: unknown }>;
    };
    let projectId = extractProjectId(payload.cloudaicompanionProject);
    let onboardSummary: unknown;
    if (!projectId) {
      const tiers = Array.isArray(payload.allowedTiers) ? payload.allowedTiers : [];
      const defaultTier = tiers.find((tier) => tier.isDefault === true && typeof tier.id === "string")
        ?? tiers.find((tier) => tier.id === "free-tier")
        ?? tiers.find((tier) => typeof tier.id === "string");
      const tierId = typeof defaultTier?.id === "string"
        ? defaultTier.id
        : typeof payload.currentTier?.id === "string"
          ? payload.currentTier.id
          : "free-tier";
      const onboardResponse = await this.#fetchAuthorized(`${googleCodeAssistBaseUrl}:onboardUser`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ tierId, metadata }),
      });
      if (!onboardResponse.ok) {
        const detail = await onboardResponse.text().catch(() => "");
        throw providerError(onboardResponse.status, `Google Code Assist onboardUser (${tierId}) failed (${onboardResponse.status}): ${detail.slice(0, 600)}`);
      }
      let operation = await onboardResponse.json() as {
        name?: unknown;
        done?: unknown;
        error?: unknown;
        response?: { cloudaicompanionProject?: unknown };
      };
      for (let attempt = 0; attempt < 12 && operation.done !== true && typeof operation.name === "string"; attempt += 1) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
        const pollResponse = await this.#fetchAuthorized(`${googleCodeAssistBaseUrl}/${operation.name.replace(/^\/+/u, "")}`, {
          headers,
        });
        if (!pollResponse.ok) break;
        operation = await pollResponse.json() as typeof operation;
      }
      onboardSummary = operation;
      if (operation.error) {
        throw providerError(403, `Google Code Assist onboardUser (${tierId}) error: ${JSON.stringify(operation.error).slice(0, 600)}`);
      }
      projectId = extractProjectId(operation.response?.cloudaicompanionProject);
    }
    if (projectId) {
      const latest = await this.#store.read().catch(() => stored);
      if (latest) {
        await this.#store.write({ ...latest, projectId }).catch(() => undefined);
      }
      return projectId;
    }
    const unsupportedClient = Array.isArray(payload.ineligibleTiers)
      && payload.ineligibleTiers.some((tier) => tier.reasonCode === "UNSUPPORTED_CLIENT");
    if (unsupportedClient) {
      throw providerError(
        403,
        "Google 已停止旧版 Gemini CLI OAuth 客户端的个人免费版访问。请前往「设置 → 连接 → Google (Gemini)」点击「获取 API Key」（https://aistudio.google.com/apikey）填入 AIza... 密钥即可使用，或为企业版 Code Assist 配置 GOOGLE_CLOUD_PROJECT。",
      );
    }
    throw providerError(
      403,
      `Google Code Assist did not return a projectId. loadCodeAssist=${JSON.stringify({
        currentTier: payload.currentTier,
        allowedTiers: payload.allowedTiers,
        ineligibleTiers: payload.ineligibleTiers,
      }).slice(0, 500)} onboardUser=${JSON.stringify(onboardSummary).slice(0, 400)}`,
    );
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

  async #resolveAuth(): Promise<{ kind: "oauth" | "api_key"; headers: Record<string, string> } | undefined> {
    const stored = await this.#store.read();
    if (stored?.authMode === "oauth" && stored.accessToken) {
      const active = stored.expiresAt && stored.expiresAt <= Date.now() + 60_000 && stored.refreshToken
        ? await this.#refreshOAuth(stored)
        : stored;
      return { kind: "oauth", headers: { authorization: `Bearer ${active.accessToken!}` } };
    }
    const apiKey = stored?.apiKey ?? envGoogleApiKey();
    if (apiKey) return { kind: "api_key", headers: { "x-goog-api-key": apiKey } };
    return undefined;
  }

  async #refreshOAuth(profile: StoredGoogleProfile): Promise<StoredGoogleProfile> {
    if (!this.#refreshInFlight) {
      this.#refreshInFlight = (async () => {
        const response = await this.#fetch(googleTokenEndpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: profile.clientId ?? this.#clientId,
            refresh_token: profile.refreshToken!,
            ...(this.#clientSecret ? { client_secret: this.#clientSecret } : {}),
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
            this.#catalogCache = undefined;
          }
          throw new OAuthGrantRevokedError("The saved Google grant is expired or revoked. Sign in again to reconnect.");
        }
        if (!response.ok) throw new Error(`Google token refresh failed (${response.status}).`);
        const tokens = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
        if (!tokens.access_token) throw new Error("Google refresh response omitted access_token.");
        const nextRefresh = tokens.refresh_token ?? profile.refreshToken;
        const current = await this.#store.read();
        if (current?.authMode !== "oauth") throw new Error("Google was disconnected during token refresh.");
        if (current.refreshToken !== profile.refreshToken || current.accessToken !== profile.accessToken) return current;
        const updated: StoredGoogleProfile = {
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
        return new Response("<main><h1>Google Gemini connected</h1><p>You can close this window and return to VibeHarness.</p></main>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const redirectUri = `http://127.0.0.1:${server.port}/auth/callback`;
    const scopes = process.env.VIBEHARNESS_GOOGLE_SCOPES?.trim() || googleDefaultScopes;
    const authorization = new URL(googleAuthorizeEndpoint);
    authorization.search = new URLSearchParams({
      response_type: "code",
      client_id: this.#clientId,
      redirect_uri: redirectUri,
      scope: scopes,
      state: options.state,
      code_challenge: options.challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    }).toString();
    const timeout = setTimeout(() => rejectCallback?.(new Error("Google sign-in expired before the browser returned.")), 180_000);
    try {
      await this.#openExternal(authorization.href);
      const callback = await callbackPromise;
      if (callback.searchParams.get("state") !== options.state) throw new Error("Google sign-in state mismatch.");
      return callback;
    } finally {
      clearTimeout(timeout);
      server.stop(false);
    }
  }
}

export const google = definePlugin<GoogleConfig>({
  name: "@vibeharness/agent.google",
  version: "0.1.0",
  configSchema,
  provides: [GoogleModelToken],
}, (context) => {
  const implementation = new GoogleProvider(context.config);
  const provider: GoogleModelProvider = {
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
  context.provide(GoogleModelToken, provider);
});
