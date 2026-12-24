import { createServiceToken } from "@vibeharness/sdk";
import { configureDesktopBrowserHost } from "../../platform/module.js";

export type BrowserHostCommand =
  | { readonly op: "navigate"; readonly url: string }
  | {
      readonly op: "preview";
      readonly path?: string;
      readonly html?: string;
      readonly name?: string;
    }
  | { readonly op: "snapshot" }
  | { readonly op: "click"; readonly ref: string }
  | { readonly op: "type"; readonly text: string; readonly ref?: string; readonly submit?: boolean }
  | { readonly op: "screenshot" }
  | { readonly op: "back" }
  | { readonly op: "reload" }
  | { readonly op: "shrink_image"; readonly path: string; readonly maxBytes?: number; readonly maxEdge?: number };

export interface ShrinkImageRequest {
  readonly path: string;
  readonly maxBytes?: number;
  readonly maxEdge?: number;
}

export interface ShrinkImageResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly data?: string;
  readonly mimeType?: string;
  readonly width?: number;
  readonly height?: number;
  readonly bytes?: number;
  readonly originalWidth?: number;
  readonly originalHeight?: number;
}

export interface BrowserHostResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly tabId?: string;
  readonly url?: string;
  readonly title?: string;
  readonly snapshot?: string;
  readonly screenshotBase64?: string;
  readonly mimeType?: string;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly clicked?: string;
  readonly trusted?: boolean;
  readonly typed?: string;
  readonly submitted?: boolean;
  readonly preview?: string;
}

export interface BrowserHostClient {
  execute(command: BrowserHostCommand, signal?: AbortSignal): Promise<BrowserHostResult>;
  shrinkImage?(request: ShrinkImageRequest, signal?: AbortSignal): Promise<ShrinkImageResult>;
}

export const BrowserHostToken = createServiceToken<BrowserHostClient>(
  "vibeharness.agent.browser-host",
);

export const unavailableBrowserHost: BrowserHostClient = {
  async execute() {
    return { ok: false, error: "The desktop browser host is not connected." };
  },
  async shrinkImage() {
    return { ok: false, error: "Image shrinking is unavailable in this host." };
  },
};

export interface BrowserHostOptions {
  readonly baseUrl: string;
  readonly token?: string;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const BROWSER_COMMAND_PATH = "/browser/command";

export function createHttpBrowserHostClient(options: BrowserHostOptions): BrowserHostClient {
  const baseUrl = parseLoopbackUrl(options.baseUrl);
  if (!baseUrl) throw new TypeError("Browser host must use a loopback HTTP URL.");

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new RangeError("Browser host timeout must be a positive integer.");
  }

  const execute = async (
    command: BrowserHostCommand,
    signal?: AbortSignal,
  ): Promise<BrowserHostResult> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json",
      };
      if (options.token) headers["x-vibeharness-browser-token"] = options.token;

      const response = await fetch(new URL(BROWSER_COMMAND_PATH, baseUrl), {
        method: "POST",
        headers,
        body: JSON.stringify(command),
        redirect: "error",
        signal: controller.signal,
      });
      const text = await response.text();
      const result = parseBrowserHostResult(text);

      if (!response.ok) {
        return {
          ok: false,
          error: result?.error
            || `Browser host HTTP ${response.status}: ${text.slice(0, 200)}`,
        };
      }
      if (!result) return { ok: false, error: "Browser host returned invalid JSON." };
      return result;
    } catch (error) {
      if (signal?.aborted) return { ok: false, error: "aborted" };
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: `Browser host request failed: ${message}` };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  };

  return {
    execute,
    async shrinkImage(request, signal) {
      const result = await execute({
        op: "shrink_image",
        path: request.path,
        ...(request.maxBytes === undefined ? {} : { maxBytes: request.maxBytes }),
        ...(request.maxEdge === undefined ? {} : { maxEdge: request.maxEdge }),
      }, signal);
      return result as ShrinkImageResult;
    },
  };
}

export function createBrowserHostFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): BrowserHostClient | undefined {
  const baseUrl = env.VIBEHARNESS_BROWSER_HOST?.trim();
  const token = env.VIBEHARNESS_BROWSER_HOST_TOKEN?.trim();
  if (env === process.env && baseUrl && token && parseLoopbackUrl(baseUrl)) {
    configureDesktopBrowserHost({ baseUrl, token });
  }
  delete env.VIBEHARNESS_BROWSER_HOST_TOKEN;
  if (!baseUrl || !parseLoopbackUrl(baseUrl)) return undefined;

  return createHttpBrowserHostClient({
    baseUrl,
    ...(token ? { token } : {}),
  });
}

function parseLoopbackUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost" && url.hostname !== "[::1]") {
      return undefined;
    }
    if (url.username || url.password) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

function parseBrowserHostResult(value: string): BrowserHostResult | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || !("ok" in parsed)) return undefined;
    if (typeof parsed.ok !== "boolean") return undefined;
    return parsed as BrowserHostResult;
  } catch {
    return undefined;
  }
}
