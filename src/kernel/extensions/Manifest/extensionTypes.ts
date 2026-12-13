import type {
  BeforeToolCallHook,
  Tool,
  ToolCallContext,
  ToolResult,
} from "@vibeharness/tool";

export type ExtensionSource = "user" | "workspace" | "builtin";
export type ExtensionPermission = "tools" | "tool-hooks";
export type AfterToolCallHook = (
  call: ToolCallContext,
  result: ToolResult,
) => Promise<ToolResult> | ToolResult;

export type ExtensionManifest = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly apiVersion: 1;
  readonly permissions: readonly ExtensionPermission[];
  readonly main?: string;
};

export type ExtensionToolApi = {
  registerTool(tool: Tool<unknown>): void;
  beforeToolCall(hook: BeforeToolCallHook): void;
  afterToolCall(hook: AfterToolCallHook): void;
  readonly logger: {
    info(...values: unknown[]): void;
    warn(...values: unknown[]): void;
    error(...values: unknown[]): void;
  };
};

export type ExtensionFactory = (
  api: ExtensionToolApi,
) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;

export type ExtensionDescriptor = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly source: ExtensionSource;
  readonly path: string;
  readonly enabled: boolean;
  readonly state: "active" | "disabled" | "failed";
  readonly tools: readonly string[];
  readonly hooks: readonly string[];
  readonly error?: string;
};

export type ExtensionRoot = {
  readonly path: string;
  readonly source: ExtensionSource;
};

export type DiscoveredExtension = {
  readonly manifest: ExtensionManifest;
  readonly source: ExtensionSource;
  readonly path: string;
  readonly entry: string;
};
