import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { definePlugin, createServiceToken, type ServiceToken } from "@vibeharness/system";
import { ModelProviderToken, type ConversationMessage, type ModelEvent, type ModelInfo, type ModelProvider, type ModelRequest, type ModelRequestOptions } from "@vibeharness/model";
import { z } from "zod";

const configSchema = z.object({
  appName: z.string().min(1).default("VibeHarness"),
  credentialsPath: z.string().min(1).optional(),
});
type ChatGPTPlanConfig = z.infer<typeof configSchema>;

const authorizeEndpoint = "https://auth.openai.com/api/accounts/authorize";
const tokenEndpoint = "https://auth.openai.com/api/accounts/oauth/token";
const apiBaseUrl = "https://api.openai.com/v1";
const requiredPlanScope = "chatgpt.tokens.use.direct";
const requestedScopes = ["openid", "profile", "email", "offline_access", "resource.invoke", requiredPlanScope].join(" ");
const resource = `${apiBaseUrl}`;

interface StoredProfile {
  readonly issuer: string;
  readonly subject: string;
  readonly email?: string;
  readonly clientId: string;
  readonly idToken: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly scopes: readonly string[];
  readonly hostId: string;
}

export interface ChatGPTPlanAccount {
  readonly email?: string;
  readonly subject: string;
  readonly clientId: string;
  readonly planUsageEnabled: boolean;
  readonly scopes: readonly string[];
}

export interface ChatGPTPlanModelProvider extends ModelProvider {
  getProfile(): Promise<ChatGPTPlanAccount | undefined>;
  signIn(): Promise<ChatGPTPlanAccount>;
  signOut(): Promise<void>;
}

export const ChatGPTPlanModelToken: ServiceToken<ChatGPTPlanModelProvider> = createServiceToken("vibe-coder-agent.model.chatgpt-plan");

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
  readonly models?: readonly { readonly slug?: string; readonly display_name?: string; readonly visibility?: string }[];
}

function base64Url(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

function decodeJwtPart<T>(encoded: string): T {
  return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
}

function toAccount(profile: StoredProfile): ChatGPTPlanAccount {
  return {
    ...(profile.email === undefined ? {} : { email: profile.email }),
    subject: profile.subject,
    clientId: profile.clientId,
    scopes: profile.scopes,
    planUsageEnabled: profile.scopes.includes(requiredPlanScope),
  };
}

function parseScopes(scope: string | undefined, fallback: readonly string[] = []): readonly string[] {
  if (!scope) return fallback;
  return [...new Set(scope.split(/\s+/).filter(Boolean))];
}

function powerShell(script: string, input: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const windowsPowerShell = Bun.env.SystemRoot
      ? resolve(
        Bun.env.SystemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      )
      : undefined;
    const executables = [
      windowsPowerShell,
      "powershell.exe",
      "pwsh.exe",
    ].filter((executable): executable is string => Boolean(executable));

    const run = (index: number): void => {
      const executable = executables[index];
      if (!executable) {
        reject(new Error(
          "Windows DPAPI needs Windows PowerShell. Install it or set " +
            "VIBEHARNESS_CREDENTIALS_KEY and run with a non-Windows Bun.",
        ));
        return;
      }

      const encodedScript = Buffer.from(script, "utf16le").toString("base64");
      const systemRoot = Bun.env.SystemRoot;
      const powershellModulePath = systemRoot
        ? resolve(
          systemRoot,
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "Modules",
        )
        : undefined;
      const child = spawn(
        executable,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedScript],
        {
          env: {
            ...process.env,
            ...(powershellModulePath === undefined
              ? {}
              : { PSModulePath: powershellModulePath }),
          },
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      let fallbackStarted = false;
      const tryNextPowerShell = (): void => {
        if (fallbackStarted) return;
        fallbackStarted = true;
        run(index + 1);
      };

      child.stdout?.on("data", (chunk: Buffer | string) => { stdout += chunk.toString(); });
      child.stderr?.on("data", (chunk: Buffer | string) => { stderr += chunk.toString(); });
      child.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.errno === -4058) tryNextPowerShell();
        else reject(error);
      });
      child.once("close", (code) => {
        if (code === 0) resolvePromise(stdout.trim());
        else if (code === -4058) tryNextPowerShell();
        else reject(new Error(
          `Windows DPAPI operation failed in ${executable}: ` +
            (stderr.trim() || `PowerShell exited with ${code}.`),
        ));
      });
      child.stdin?.end(input);
    };

    run(0);
  });
}

class ProtectedCredentialStore {
  constructor(readonly filePath: string) {}

  async read(): Promise<StoredProfile | undefined> {
    const file = Bun.file(this.filePath);
    if (!(await file.exists())) return undefined;
    const encrypted = await file.text();
    const plaintext = process.platform === "win32"
      ? await powerShell(
        "$ErrorActionPreference='SilentlyContinue'; Import-Module Microsoft.PowerShell.Security; $ErrorActionPreference='Stop'; $enc=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())); $sec=ConvertTo-SecureString $enc; $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec); try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }",
        Buffer.from(encrypted, "utf8").toString("base64"),
      )
      : this.#decryptWithEnvironmentKey(encrypted);
    return JSON.parse(plaintext) as StoredProfile;
  }

  async write(profile: StoredProfile): Promise<void> {
    const plaintext = JSON.stringify(profile);
    const encrypted = process.platform === "win32"
      ? await powerShell(
        "$ErrorActionPreference='SilentlyContinue'; Import-Module Microsoft.PowerShell.Security; $ErrorActionPreference='Stop'; $plain=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())); $sec=ConvertTo-SecureString $plain -AsPlainText -Force; ConvertFrom-SecureString $sec",
        Buffer.from(plaintext, "utf8").toString("base64"),
      )
      : this.#encryptWithEnvironmentKey(plaintext);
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
      throw new Error("Set VIBEHARNESS_CREDENTIALS_KEY to a 32-byte hex key to store credentials outside Windows DPAPI.");
    }
    return Buffer.from(value, "hex");
  }
}

class ChatGPTPlanProvider implements ChatGPTPlanModelProvider {
  readonly id = "openai-chatgpt-plan";
  readonly #store: ProtectedCredentialStore;
  readonly #hostIdPath: string;
  #refreshInFlight: Promise<StoredProfile> | undefined;

  constructor(readonly appName: string, credentialsPath?: string) {
    const localData = Bun.env.LOCALAPPDATA ?? resolve(homedir(), ".local", "share");
    this.#store = new ProtectedCredentialStore(resolve(credentialsPath ?? resolve(localData, "VibeHarness", "chatgpt-plan.enc")));
    this.#hostIdPath = `${this.#store.filePath}.host-id`;
  }

  async getProfile(): Promise<ChatGPTPlanAccount | undefined> {
    const stored = await this.#store.read();
    return stored ? toAccount(stored) : undefined;
  }

  async signIn(): Promise<ChatGPTPlanAccount> {
    const previous = await this.#store.read();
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
      clientId: previous?.clientId ?? "dynamic_agent_client",
      ...(previous?.idToken === undefined ? {} : { idTokenHint: previous.idToken }),
    });
    if (callback.searchParams.get("state") !== state) throw new Error("ChatGPT sign-in state did not match this authorization attempt.");
    const callbackError = callback.searchParams.get("error");
    if (callbackError) throw new Error(callback.searchParams.get("error_description") ?? `ChatGPT sign-in failed: ${callbackError}.`);
    const code = callback.searchParams.get("code");
    if (!code) throw new Error("ChatGPT sign-in callback did not contain an authorization code.");
    const callbackClientId = callback.searchParams.get("client_id") ?? previous?.clientId;
    if (!callbackClientId) throw new Error("ChatGPT did not return the issued client ID for the new registration.");
    if (previous && callbackClientId !== previous.clientId) throw new Error("ChatGPT returned a different client ID for this saved account.");

    const redirectUri = callback.searchParams.get("redirect_uri");
    if (!redirectUri) throw new Error("ChatGPT sign-in callback did not retain the loopback redirect URI.");
    const tokens = await this.#exchangeCode({ code, verifier, redirectUri, clientId: callbackClientId });
    const scopes = parseScopes(tokens.scope ?? callback.searchParams.get("scope") ?? undefined);
    if (!scopes.includes(requiredPlanScope)) {
      throw new Error("The ChatGPT account did not grant the optional ChatGPT plan usage permission.");
    }
    if (!tokens.id_token) throw new Error("The ChatGPT token response did not include an ID token.");
    const identity = await this.#verifyIdToken(tokens.id_token, callbackClientId, nonce);
    if (previous && identity.subject !== previous.subject) throw new Error("The selected ChatGPT account does not match the saved account registration.");
    const profile: StoredProfile = {
      issuer: identity.issuer,
      subject: identity.subject,
      ...(identity.email === undefined ? {} : { email: identity.email }),
      clientId: callbackClientId,
      idToken: tokens.id_token,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? previous?.refreshToken ?? "",
      expiresAt: Date.now() + tokens.expires_in * 1_000,
      scopes,
      hostId,
    };
    if (!profile.refreshToken) throw new Error("ChatGPT did not return a renewable session token.");
    await this.#store.write(profile);
    return toAccount(profile);
  }

  async signOut(): Promise<void> {
    const profile = await this.#store.read();
    if (!profile) return;
    const discoveryResponse = await fetch("https://auth.openai.com/.well-known/openid-configuration");
    if (!discoveryResponse.ok) throw new Error(`Could not discover the ChatGPT revocation endpoint (${discoveryResponse.status}).`);
    const discovery = await discoveryResponse.json() as { revocation_endpoint?: string };
    if (!discovery.revocation_endpoint) throw new Error("ChatGPT did not publish a revocation endpoint.");
    const body = new URLSearchParams({ token: profile.refreshToken, token_type_hint: "refresh_token", client_id: profile.clientId });
    const response = await fetch(discovery.revocation_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    if (!response.ok) throw new Error(`ChatGPT session revocation failed (${response.status}); local credentials were retained.`);
    await this.#store.clear();
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    const profile = await this.#validProfile();
    const response = await fetch(`${apiBaseUrl}/models`, { headers: { authorization: `Bearer ${profile.accessToken}` } });
    const payload = await this.#readApiResponse<ModelCatalogPayload>(response);
    return (payload.models ?? [])
      .filter((model) => model.visibility === "list" && typeof model.slug === "string")
      .map((model) => ({ id: model.slug as string, displayName: model.display_name ?? model.slug as string, provider: this.id }));
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    const model = (await this.listModels()).find((entry) => entry.id === modelId);
    if (!model) throw new Error(`Model '${modelId}' is not available to the connected ChatGPT account.`);
    return model;
  }

  async *generate(request: ModelRequest, options: ModelRequestOptions = {}): AsyncIterable<ModelEvent> {
    const profile = await this.#validProfile();
    const input = request.messages.flatMap((message) => toResponsesInput(message));
    const body: Record<string, unknown> = {
      model: request.model,
      input,
      store: false,
      stream: true,
      ...(request.instructions ? { instructions: request.instructions } : {}),
      ...(request.tools && request.tools.length > 0 ? {
        tools: request.tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description, parameters: tool.jsonSchema })),
      } : {}),
    };
    if (!body.model) throw new Error("Select a model from the connected ChatGPT account before generating a response.");
    const response = await fetch(`${apiBaseUrl}/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${profile.accessToken}`, "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(body),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) throw new Error(await this.#apiError(response));
    if (!response.body) throw new Error("ChatGPT Responses API returned no event stream.");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let completed = false;
    const functionItems = new Map<string, { callId: string; name: string; arguments: string }>();
    const processPacket = (packet: string): ModelEvent[] => {
      const data = packet.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (!data || data === "[DONE]") return [];
      const event = JSON.parse(data) as Record<string, unknown>;
      const type = event.type;
      if (type === "response.output_text.delta" && typeof event.delta === "string") return [{ type: "text_delta", text: event.delta }];
      if (type === "response.output_item.added" && isFunctionCall(event.item)) {
        const item = event.item;
        functionItems.set(item.id, { callId: item.call_id ?? item.id, name: item.name, arguments: typeof item.arguments === "string" ? item.arguments : "" });
        return [];
      }
      if (type === "response.function_call_arguments.delta" && typeof event.item_id === "string" && typeof event.delta === "string") {
        const item = functionItems.get(event.item_id);
        if (item) item.arguments += event.delta;
        return [];
      }
      if (type === "response.output_item.done" && isFunctionCall(event.item)) {
        const item = event.item;
        const pending = functionItems.get(item.id);
        const encodedArguments = pending?.arguments || item.arguments || "{}";
        let args: unknown;
        try { args = JSON.parse(encodedArguments); }
        catch { throw new Error(`Model returned invalid JSON arguments for tool '${item.name}'.`); }
        functionItems.delete(item.id);
        return [{ type: "tool_call", id: pending?.callId ?? item.call_id ?? item.id, name: item.name, arguments: args }];
      }
      if (type === "response.completed") {
        completed = true;
        const usage = isRecord(event.response) && isRecord(event.response.usage) ? event.response.usage : undefined;
        const events: ModelEvent[] = [];
        if (usage && typeof usage.input_tokens === "number" && typeof usage.output_tokens === "number") {
          events.push({ type: "usage", inputTokens: usage.input_tokens, outputTokens: usage.output_tokens });
        }
        events.push({ type: "done" });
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

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        while (true) {
          const boundary = buffer.search(/\r?\n\r?\n/);
          if (boundary < 0) break;
          const packet = buffer.slice(0, boundary);
          const delimiter = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] ?? "\n\n";
          buffer = buffer.slice(boundary + delimiter.length);
          for (const event of processPacket(packet)) yield event;
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) for (const event of processPacket(buffer)) yield event;
      if (!completed) throw new Error("ChatGPT Responses stream ended without response.completed.");
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  async #authorize(options: { state: string; nonce: string; challenge: string; hostId: string; clientId: string; idTokenHint?: string }): Promise<URL> {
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
      ...(options.idTokenHint === undefined ? {} : { id_token_hint: options.idTokenHint }),
    }).toString();
    const timeout = setTimeout(() => rejectCallback?.(new Error("ChatGPT sign-in expired before the browser returned.")), 180_000);
    try {
      console.info("Opening the browser for Sign in with ChatGPT…");
      const browser = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", authorization.href], { detached: true, stdio: "ignore", windowsHide: true });
      browser.once("error", (error) => rejectCallback?.(new Error(`Could not open the sign-in browser: ${error.message}`)));
      browser.unref();
      const callback = await callbackPromise;
      if (callback.searchParams.get("state") !== options.state) throw new Error("ChatGPT sign-in state did not match this authorization attempt.");
      const issuedClientId = callback.searchParams.get("client_id");
      if (options.clientId === "dynamic_agent_client" && !issuedClientId) throw new Error("ChatGPT did not return an issued client ID for the new registration.");
      if (options.clientId !== "dynamic_agent_client" && issuedClientId && issuedClientId !== options.clientId) throw new Error("ChatGPT returned a different issued client ID.");
      return callback;
    } finally {
      clearTimeout(timeout);
      server.stop(true);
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
    const response = await fetch(tokenEndpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    return this.#readApiResponse<OAuthTokenResponse>(response);
  }

  async #verifyIdToken(token: string, clientId: string, nonce: string): Promise<{ issuer: string; subject: string; email?: string }> {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("ChatGPT returned a malformed ID token.");
    const header = decodeJwtPart<JwtHeader>(parts[0] ?? "");
    const claims = decodeJwtPart<JwtClaims>(parts[1] ?? "");
    if (header.alg !== "RS256" || !header.kid) throw new Error("ChatGPT ID token uses an unsupported signing key.");
    const jwksResponse = await fetch("https://auth.openai.com/.well-known/jwks.json");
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

  async #validProfile(): Promise<StoredProfile> {
    const profile = await this.#store.read();
    if (!profile) throw new Error("Connect a ChatGPT account first by calling the model provider's signIn() method.");
    if (!profile.scopes.includes(requiredPlanScope)) throw new Error("The saved ChatGPT account has not granted ChatGPT plan usage permission.");
    if (profile.expiresAt > Date.now() + 60_000) return profile;
    if (!this.#refreshInFlight) {
      this.#refreshInFlight = this.#refresh(profile).finally(() => { this.#refreshInFlight = undefined; });
    }
    return this.#refreshInFlight;
  }

  async #refresh(profile: StoredProfile): Promise<StoredProfile> {
    const body = new URLSearchParams({ grant_type: "refresh_token", client_id: profile.clientId, refresh_token: profile.refreshToken, resource });
    const response = await fetch(tokenEndpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    const tokens = await this.#readApiResponse<OAuthTokenResponse>(response);
    const refreshed: StoredProfile = {
      ...profile,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? profile.refreshToken,
      expiresAt: Date.now() + tokens.expires_in * 1_000,
      scopes: parseScopes(tokens.scope, profile.scopes),
    };
    if (!refreshed.scopes.includes(requiredPlanScope)) throw new Error("The refreshed ChatGPT grant no longer includes ChatGPT plan usage permission.");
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
    try {
      const parsed = JSON.parse(body) as { error?: string | { message?: string }; message?: string };
      const detail = typeof parsed.error === "string" ? parsed.error : parsed.error?.message ?? parsed.message;
      return `OpenAI request failed (${response.status})${detail ? `: ${detail}` : "."}`;
    } catch {
      return `OpenAI request failed (${response.status}).`;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFunctionCall(value: unknown): value is { readonly id: string; readonly call_id?: string; readonly name: string; readonly arguments?: string } {
  return isRecord(value) && value.type === "function_call" && typeof value.id === "string" && typeof value.name === "string";
}

function toResponsesInput(message: ConversationMessage): Record<string, unknown>[] {
  if (message.role === "tool") {
    if (!message.toolCallId) throw new Error("Tool result messages need a toolCallId for the Responses API.");
    return [{ type: "function_call_output", call_id: message.toolCallId, output: message.content }];
  }
  const role = message.role === "system" ? "developer" : message.role;
  const items: Record<string, unknown>[] = [];
  if (message.content || !message.toolCalls?.length) items.push({ role, content: message.content });
  for (const call of message.toolCalls ?? []) {
    items.push({ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments) });
  }
  return items;
}

export const chatGPTPlanPlugin = definePlugin<ChatGPTPlanConfig>({
  name: "@vibeharness/vibe-coder-agent.chatgpt-plan",
  version: "0.1.0",
  configSchema,
  provides: [ModelProviderToken, ChatGPTPlanModelToken],
}, (context) => {
  const implementation = new ChatGPTPlanProvider(context.config.appName, context.config.credentialsPath);
  const provider: ChatGPTPlanModelProvider = {
    id: implementation.id,
    getProfile: () => withOperation(() => implementation.getProfile()),
    signIn: () => withOperation(() => implementation.signIn()),
    signOut: () => withOperation(() => implementation.signOut()),
    listModels: () => withOperation(() => implementation.listModels()),
    resolveModel: (modelId) => withOperation(() => implementation.resolveModel(modelId)),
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
  context.provide(ModelProviderToken, provider);
  context.provide(ChatGPTPlanModelToken, provider);
});
