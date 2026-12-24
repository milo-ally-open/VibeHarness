import type { McpServerConfig } from "./mcpConfig.js";

export type McpServerStatus = {
  readonly status: "connecting" | "ready" | "failed" | "unconfigured" | "needs_auth";
  readonly toolCount: number;
  readonly error?: string;
  readonly missingEnv?: readonly string[];
  readonly oauthAuthorized?: boolean;
};

export type McpToolInfo = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations?: { readonly readOnlyHint?: boolean };
};

export type McpContent = {
  readonly type?: string;
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
  readonly uri?: string;
  readonly name?: string;
  readonly resource?: {
    readonly uri?: string;
    readonly text?: string;
    readonly mimeType?: string;
  };
};

export type McpCallResult = {
  readonly content?: readonly McpContent[];
  readonly structuredContent?: Readonly<Record<string, unknown>>;
  readonly isError?: boolean;
};

export type McpClient = {
  listTools(): Promise<{ readonly tools: readonly McpToolInfo[] }>;
  callTool(input: {
    readonly name: string;
    readonly arguments: Record<string, unknown>;
  }, options: { readonly timeout: number; readonly signal?: AbortSignal }): Promise<McpCallResult>;
  close(): Promise<void>;
  onclose?: (() => void) | undefined;
};

export type McpClientFactory = (
  config: McpServerConfig,
  serverName: string,
  homeDirectory?: string,
  environment?: Readonly<Record<string, string | undefined>>,
) => Promise<McpClient>;

export type McpToolCall = (
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
  options: { readonly timeout: number; readonly signal?: AbortSignal },
) => Promise<McpCallResult>;
