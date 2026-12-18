import { spawn } from "node:child_process";
import { childProcessEnvironment } from "../../platform/childEnvironment.js";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

const OAUTH_DIRECTORY = join(".vibeharness", "mcp-oauth");
const DEFAULT_CALLBACK_PORT = 53683;
const CALLBACK_PATH = "/callback";
const DEFAULT_AUTHORIZATION_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_CLIENT_METADATA_URL =
  "https://raw.githubusercontent.com/milo-ally-open/VibeHarness/main/resources/well-known/oauth-client.json";
const DEFAULT_CLIENT_METADATA_CANDIDATES = [
  process.env.VIBEHARNESS_MCP_CIMD_URL ?? DEFAULT_CLIENT_METADATA_URL,
  "https://cdn.jsdelivr.net/gh/milo-ally-open/VibeHarness@main/resources/well-known/oauth-client.json",
  DEFAULT_CLIENT_METADATA_URL,
];

type StoredOAuthState = {
  readonly issuer?: string;
  readonly clientInformation?: OAuthClientInformationMixed;
  readonly tokens?: OAuthTokens;
  readonly codeVerifier?: string;
};

export type McpOAuthOptions = {
  readonly serverName: string;
  readonly serverUrl: string;
  readonly homeDirectory: string;
  readonly scopes?: readonly string[];
  readonly clientId?: string;
  readonly clientMetadataUrl?: string;
  readonly openBrowser?: (url: string) => void;
  readonly authorizationTimeoutMs?: number;
  readonly probeCimd?: boolean;
  readonly cimdCandidates?: readonly string[];
};

export function browserOpenCommand(
  platform: NodeJS.Platform,
  url: string,
): { readonly command: string; readonly args: readonly string[] } {
  if (platform === "win32") {
    return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  }
  if (platform === "darwin") return { command: "open", args: [url] };
  return { command: "xdg-open", args: [url] };
}

function openInBrowser(url: string): void {
  const { command, args } = browserOpenCommand(process.platform, url);
  try {
    spawn(command, [...args], {
      detached: true,
      env: childProcessEnvironment(),
      stdio: "ignore",
    }).unref();
  } catch {
    // The authorization URL remains available through the provider callback for a host UI.
  }
}

function safeServerName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "server";
}

export class McpOAuthProvider implements OAuthClientProvider {
  clientMetadataUrl?: string;
  readonly #options: McpOAuthOptions;
  readonly #stateFile: string;
  #stored: StoredOAuthState = {};
  #loaded = false;
  #callbackServer: Server | undefined;
  #callbackPort = 0;
  #authorizationState = "";
  #pendingVerifier: string | undefined;
  #browserLaunched = false;
  #authorizationTask: Promise<void> | undefined;
  #pendingCode: Promise<string> | undefined;
  #pendingTimer: ReturnType<typeof setTimeout> | undefined;
  #resolveCode: ((code: string) => void) | undefined;
  #rejectCode: ((error: Error) => void) | undefined;
  #bufferedCode: string | undefined;
  #bufferedError: Error | undefined;

  constructor(options: McpOAuthOptions) {
    this.#options = options;
    const metadataUrl = options.clientMetadataUrl === ""
      ? undefined
      : options.clientMetadataUrl ?? (options.clientId?.startsWith("https://")
        ? options.clientId
        : undefined);
    if (metadataUrl) this.clientMetadataUrl = metadataUrl;
    this.#stateFile = join(
      options.homeDirectory,
      OAUTH_DIRECTORY,
      `${safeServerName(options.serverName)}.json`,
    );
  }

  get redirectUrl(): string | undefined {
    return this.#callbackPort > 0
      ? `http://127.0.0.1:${this.#callbackPort}${CALLBACK_PATH}`
      : undefined;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "VibeHarness",
      client_uri: "https://github.com/milo-ally-open/VibeHarness",
      redirect_uris: [this.redirectUrl ?? `http://127.0.0.1${CALLBACK_PATH}`],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(this.#options.scopes?.length
        ? { scope: this.#options.scopes.join(" ") }
        : {}),
    };
  }

  async prepare(): Promise<void> {
    await this.#prepareClientMetadata();
    await this.#ensureCallbackServer();
  }

  state(): string {
    this.#authorizationState = randomBytes(16).toString("hex");
    return this.#authorizationState;
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    await this.#load();
    const clientId = this.#options.clientId;
    if (clientId && !clientId.startsWith("https://")) {
      return { client_id: clientId };
    }
    return this.#stored.clientInformation;
  }

  async saveClientInformation(information: OAuthClientInformationMixed): Promise<void> {
    await this.#load();
    this.#stored = {
      ...this.#stored,
      issuer: this.#options.serverUrl,
      clientInformation: information,
    };
    await this.#persist();
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    await this.#load();
    return this.#stored.tokens;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.#load();
    this.#stored = { ...this.#stored, issuer: this.#options.serverUrl, tokens };
    await this.#persist();
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await this.#load();
    this.#pendingVerifier ??= codeVerifier;
    this.#stored = {
      ...this.#stored,
      issuer: this.#options.serverUrl,
      codeVerifier: this.#pendingVerifier,
    };
    await this.#persist();
  }

  async codeVerifier(): Promise<string> {
    await this.#load();
    const verifier = this.#pendingVerifier ?? this.#stored.codeVerifier;
    if (!verifier) throw new Error("No OAuth code verifier is available.");
    return verifier;
  }

  redirectToAuthorization(url: URL): void {
    if (this.#browserLaunched) return;
    this.#browserLaunched = true;
    (this.#options.openBrowser ?? openInBrowser)(url.toString());
  }

  async clearTokens(): Promise<void> {
    await this.#load();
    const { tokens: _tokens, codeVerifier: _verifier, ...registration } = this.#stored;
    this.#stored = registration;
    await this.#persist();
  }

  ensureAuthorized(): Promise<void> {
    if (this.#authorizationTask) return this.#authorizationTask;
    const task = this.#ensureAuthorized();
    const tracked = task.finally(() => {
      if (this.#authorizationTask === tracked) this.#authorizationTask = undefined;
    });
    this.#authorizationTask = tracked;
    return tracked;
  }

  async #ensureAuthorized(): Promise<void> {
    await this.#load();
    if (this.#stored.tokens) return;
    await this.#ensureCallbackServer();
    try {
      const result = await auth(this, { serverUrl: this.#options.serverUrl });
      if (result === "AUTHORIZED") return;
      if (result !== "REDIRECT") throw new Error(`Unexpected OAuth result: ${String(result)}`);
      const code = await this.#waitForCode();
      const exchanged = await auth(this, {
        serverUrl: this.#options.serverUrl,
        authorizationCode: code,
      });
      if (exchanged !== "AUTHORIZED") {
        throw new Error(`OAuth token exchange failed: ${String(exchanged)}`);
      }
    } finally {
      this.#resetFlow();
      await this.close();
    }
  }

  resolveAuthorizationCode(url: URL): void {
    const error = url.searchParams.get("error");
    if (error) {
      const description = url.searchParams.get("error_description") ?? error;
      this.#deliverError(new Error(`OAuth server returned ${error}: ${description}`));
      return;
    }
    if (url.searchParams.get("state") !== this.#authorizationState) {
      this.#deliverError(new Error("OAuth callback state mismatch (possible CSRF)."));
      return;
    }
    const code = url.searchParams.get("code");
    if (!code) {
      this.#deliverError(new Error("OAuth callback is missing its authorization code."));
      return;
    }
    if (this.#resolveCode) this.#resolveCode(code);
    else this.#bufferedCode = code;
    this.#clearPending();
  }

  async close(): Promise<void> {
    const server = this.#callbackServer;
    this.#callbackServer = undefined;
    this.#callbackPort = 0;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async #load(): Promise<void> {
    if (this.#loaded) return;
    this.#loaded = true;
    const stored = await readFile(this.#stateFile, "utf8")
      .then((text) => JSON.parse(text) as StoredOAuthState)
      .catch(() => undefined);
    this.#stored = stored?.issuer === this.#options.serverUrl ? stored : {};
  }

  async #prepareClientMetadata(): Promise<void> {
    if (!this.#options.probeCimd || this.clientMetadataUrl
      || this.#options.clientMetadataUrl === ""
      || (this.#options.clientId && !this.#options.clientId.startsWith("https://"))) {
      return;
    }
    if (await this.#supportsDynamicRegistration()) return;
    const candidates = this.#options.cimdCandidates ?? DEFAULT_CLIENT_METADATA_CANDIDATES;
    const results = await Promise.all(candidates.map(async (url) => ({
      url,
      live: await this.#isLiveClientMetadata(url),
    })));
    const selected = results.find((result) => result.live)?.url;
    if (selected) this.clientMetadataUrl = selected;
  }

  async #supportsDynamicRegistration(): Promise<boolean> {
    try {
      const origin = new URL(this.#options.serverUrl).origin;
      const response = await fetch(`${origin}/.well-known/oauth-authorization-server`, {
        redirect: "follow",
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return false;
      const metadata = await response.json() as { registration_endpoint?: unknown };
      return typeof metadata.registration_endpoint === "string"
        && metadata.registration_endpoint.length > 0;
    } catch {
      return false;
    }
  }

  async #isLiveClientMetadata(url: string): Promise<boolean> {
    try {
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        redirect: "follow",
        signal: AbortSignal.timeout(4_000),
      });
      if (!response.ok) return false;
      const metadata = await response.json() as {
        readonly client_name?: unknown;
        readonly redirect_uris?: unknown;
      };
      return typeof metadata.client_name === "string"
        && Array.isArray(metadata.redirect_uris);
    } catch {
      return false;
    }
  }

  async #persist(): Promise<void> {
    await mkdir(dirname(this.#stateFile), { recursive: true });
    const temporaryFile = `${this.#stateFile}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      await writeFile(temporaryFile, `${JSON.stringify(this.#stored, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryFile, this.#stateFile);
      if (process.platform !== "win32") await chmod(this.#stateFile, 0o600);
    } finally {
      await rm(temporaryFile, { force: true });
    }
  }

  async #ensureCallbackServer(): Promise<void> {
    if (this.#callbackServer) return;
    const handler = (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => {
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${this.#callbackPort}`);
      if (url.pathname !== CALLBACK_PATH) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><meta charset=utf-8><title>VibeHarness</title><p>授权完成，请返回 VibeHarness。</p>");
      this.resolveAuthorizationCode(url);
    };
    const listen = (port: number): Promise<Server> => new Promise((resolve, reject) => {
      const server = createServer(handler);
      server.once("error", (error) => reject(error));
      server.listen(port, "127.0.0.1", () => {
        server.removeAllListeners("error");
        resolve(server);
      });
    });
    try {
      this.#callbackServer = await listen(DEFAULT_CALLBACK_PORT);
      this.#callbackPort = DEFAULT_CALLBACK_PORT;
    } catch {
      this.#callbackServer = await listen(0);
      const address = this.#callbackServer.address();
      this.#callbackPort = address && typeof address === "object" ? address.port : 0;
    }
  }

  #waitForCode(): Promise<string> {
    if (this.#bufferedError) {
      const error = this.#bufferedError;
      this.#bufferedError = undefined;
      return Promise.reject(error);
    }
    if (this.#bufferedCode) {
      const code = this.#bufferedCode;
      this.#bufferedCode = undefined;
      return Promise.resolve(code);
    }
    if (this.#pendingCode) return this.#pendingCode;
    const timeoutMs = this.#options.authorizationTimeoutMs ?? DEFAULT_AUTHORIZATION_TIMEOUT_MS;
    this.#pendingCode = new Promise((resolve, reject) => {
      this.#resolveCode = resolve;
      this.#rejectCode = reject;
      this.#pendingTimer = setTimeout(() => {
        this.#deliverError(new Error(`OAuth authorization timed out after ${Math.round(timeoutMs / 1000)} seconds.`));
      }, timeoutMs);
      this.#pendingTimer.unref?.();
    });
    return this.#pendingCode;
  }

  #deliverError(error: Error): void {
    if (this.#rejectCode) this.#rejectCode(error);
    else this.#bufferedError = error;
    this.#clearPending();
  }

  #clearPending(): void {
    if (this.#pendingTimer) clearTimeout(this.#pendingTimer);
    this.#pendingTimer = undefined;
    this.#resolveCode = undefined;
    this.#rejectCode = undefined;
    this.#pendingCode = undefined;
  }

  #resetFlow(): void {
    this.#authorizationState = "";
    this.#pendingVerifier = undefined;
    this.#browserLaunched = false;
    this.#bufferedCode = undefined;
    this.#bufferedError = undefined;
  }
}
