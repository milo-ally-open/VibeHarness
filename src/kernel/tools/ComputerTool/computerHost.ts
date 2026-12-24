import { createServiceToken } from "@vibeharness/sdk";
import { getDesktopBrowserHostConfig } from "../../platform/module.js";

export type ComputerHostCommand =
  | {
      readonly op: "screenshot";
      readonly region?: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
    }
  | {
      readonly op: "mouse";
      readonly action:
        | "move"
        | "left_click"
        | "right_click"
        | "double_click"
        | "middle_click"
        | "drag"
        | "scroll";
      readonly x: number;
      readonly y: number;
      readonly toX?: number;
      readonly toY?: number;
      readonly deltaX?: number;
      readonly deltaY?: number;
    }
  | {
      readonly op: "keyboard";
      readonly action: "type" | "key" | "hotkey";
      readonly text?: string;
      readonly keys?: readonly string[];
    }
  | {
      readonly op: "windows";
      readonly action: "list" | "focus";
      readonly title?: string;
    };

export interface ComputerWindowInfo {
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ComputerHostResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly screenshotBase64?: string;
  readonly mimeType?: string;
  readonly logicalWidth?: number;
  readonly logicalHeight?: number;
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  readonly scaleFactor?: number;
  readonly x?: number;
  readonly y?: number;
  readonly action?: string;
  readonly windows?: readonly ComputerWindowInfo[];
  readonly focused?: ComputerWindowInfo;
}

export interface ComputerHostClient {
  execute(command: ComputerHostCommand, signal?: AbortSignal): Promise<ComputerHostResult>;
}

export const ComputerHostToken = createServiceToken<ComputerHostClient>(
  "vibeharness.agent.computer-host",
);

export const unavailableComputerHost: ComputerHostClient = {
  async execute() {
    return { ok: false, error: "The desktop ComputerUse host is not connected." };
  },
};

const DEFAULT_TIMEOUT_MS = 30_000;
const COMPUTER_COMMAND_PATH = "/computer/command";

function parseLoopbackUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:") return undefined;
    const host = url.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

export function createHttpComputerHostClient(options: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly timeoutMs?: number;
}): ComputerHostClient {
  const baseUrl = parseLoopbackUrl(options.baseUrl);
  if (!baseUrl) throw new TypeError("ComputerUse host must use a loopback HTTP URL.");

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new RangeError("ComputerUse host timeout must be a positive integer.");
  }

  return {
    async execute(command, signal) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort(signal?.reason);
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        const response = await fetch(new URL(COMPUTER_COMMAND_PATH, baseUrl), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(options.token ? { "x-vibeharness-browser-token": options.token } : {}),
          },
          body: JSON.stringify(command),
          signal: controller.signal,
        });
        const text = await response.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return {
            ok: false,
            error: `ComputerUse host returned invalid JSON (${response.status}).`,
          };
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return { ok: false, error: `ComputerUse host returned invalid response (${response.status}).` };
        }
        return parsed as ComputerHostResult;
      } catch (error) {
        if (signal?.aborted) {
          return { ok: false, error: "ComputerUse action was cancelled." };
        }
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

export function createComputerHostFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ComputerHostClient | undefined {
  const configured = env === process.env ? getDesktopBrowserHostConfig() : undefined;
  const baseUrl = (configured?.baseUrl ?? env.VIBEHARNESS_BROWSER_HOST)?.trim();
  if (!baseUrl) return undefined;
  const token = (configured?.token ?? env.VIBEHARNESS_BROWSER_HOST_TOKEN)?.trim();
  return createHttpComputerHostClient({
    baseUrl,
    ...(token ? { token } : {}),
  });
}
