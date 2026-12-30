import type {
  BeforeToolCallHook,
  Tool,
  ToolCallContext,
  ToolResult,
} from "@vibeharness/tool";

import type { BrowserHostClient } from "../../platform/browserHost.js";
import type { ComputerHostClient } from "../../platform/computerHost.js";

export type ExtensionSource = "user" | "workspace" | "builtin";
export type ExtensionPermission =
  | "tools"
  | "tool-hooks"
  | "commands"
  | "storage"
  | "lifecycle-hooks"
  | "browser"
  | "computer-use";
export type ExtensionTurnEndEvent = {
  readonly hook: "turn_end";
  readonly sessionId: string;
  readonly turnId: string;
  readonly status: "completed" | "aborted" | "error" | "interrupted";
  readonly error?: string;
};
export type ExtensionTurnStartEvent = {
  readonly hook: "turn_start";
  readonly sessionId: string;
  readonly turnId: string;
  readonly text: string;
};
export type ExtensionHook = "turn_start" | "turn_end";
export type ExtensionHookEvents = {
  readonly turn_start: ExtensionTurnStartEvent;
  readonly turn_end: ExtensionTurnEndEvent;
};
export type ExtensionHookHandler<Event> = (event: Event) => void | Promise<void>;
export type AfterToolCallHook = (
  call: ToolCallContext,
  result: ToolResult,
) => Promise<ToolResult> | ToolResult;

export type ExtensionCommand = {
  readonly name: string;
  readonly description?: string;
  run(argumentsText: string): string | Promise<string>;
};

export type ExtensionCommandInfo = {
  readonly name: string;
  readonly description?: string;
  readonly source: `plugin:${string}`;
};

export type ExtensionManifest = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly apiVersion: 1;
  readonly permissions: readonly ExtensionPermission[];
  readonly main?: string;
};

/**
 * A plugin tool may omit ToolProgram when it only needs to execute calls.
 * The host supplies the standard inspect-only program in that case.
 */
export type ExtensionTool<Args = unknown> = Omit<Tool<Args>, "program"> & {
  readonly program?: Tool<Args>["program"];
};

export type ExtensionToolApi = {
  registerTool<Args>(tool: ExtensionTool<Args>): void;
  beforeToolCall(hook: BeforeToolCallHook): void;
  afterToolCall(hook: AfterToolCallHook): void;
  on<Event extends ExtensionHook>(
    event: Event,
    handler: ExtensionHookHandler<ExtensionHookEvents[Event]>,
  ): void;
  registerCommand(command: ExtensionCommand): void;
  readonly storage: {
    get<T>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
  };
  readonly logger: {
    info(...values: unknown[]): void;
    warn(...values: unknown[]): void;
    error(...values: unknown[]): void;
  };
  readonly browserHost?: BrowserHostClient | undefined;
  readonly computerHost?: ComputerHostClient | undefined;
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
  readonly commands: readonly string[];
  readonly error?: string;
};

export type ExtensionRoot = {
  readonly path: string;
  readonly source: ExtensionSource;
  /** A repository or home root containing .agents/plugins/marketplace.json. */
  readonly agentMarketplace?: boolean;
};

export type ExtensionHostOptions = {
  readonly storageRoot?: string;
  readonly statePath?: string;
};

export type DiscoveredExtension = {
  readonly manifest: ExtensionManifest;
  readonly source: ExtensionSource;
  readonly path: string;
  readonly entry?: string;
};
