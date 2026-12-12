import type { PluginDefinition } from "./plugin.js";
import type { PluginFiber } from "./plugin-fiber.js";

export interface ReloadResult {
  readonly fiber: PluginFiber;
  readonly cleanupError?: unknown;
}

export interface PluginReplacementTransaction {
  prepare(): Promise<void>;
  validate(): Promise<void>;
  commit(): Promise<ReloadResult>;
  rollback(): Promise<void>;
}

export interface ReloadablePluginRuntime {
  createPluginReplacementTransaction<Config>(
    name: string,
    definition: PluginDefinition<Config>,
    config?: unknown,
    options?: { readonly quiesceTimeoutMs?: number },
  ): PluginReplacementTransaction;
  addPlugin<Config>(definition: PluginDefinition<Config>, config?: unknown): Promise<PluginFiber<Config> | undefined>;
  removePlugin(name: string): Promise<void>;
  listPlugins(): readonly { name: string; version: string; state: string; enabled: boolean }[];
}
