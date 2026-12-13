import type { Tool } from "@vibeharness/tool";

export type ExtensionSource = "user" | "workspace" | "builtin";

export type ExtensionManifest = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly apiVersion: 1;
  readonly permissions: readonly ["tools"];
  readonly main?: string;
};

export type ExtensionToolApi = {
  registerTool(tool: Tool<unknown>): void;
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
