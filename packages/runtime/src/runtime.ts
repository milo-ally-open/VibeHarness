import {
  createPluginRuntime as createSystemRuntime,
  createPluginRuntimeFromManifest as createSystemRuntimeFromManifest,
  PluginRuntime,
  type PluginEntry,
  type PluginManifest,
  type PluginManifestEntry,
  type RuntimeOptions,
  type ReloadResult,
  type PluginReplacementTransaction,
} from "@vibeharness/system";
import type { PluginDefinition, PluginFiber, ReloadablePluginRuntime, ServiceToken } from "@vibeharness/system";
import { AgentLoopToken, type AgentCapabilities, type AgentEvent, type AgentInput } from "@vibeharness/loop";
import { ModelProviderToken } from "@vibeharness/model";
import { ContextManagerToken, SessionStoreToken } from "@vibeharness/context";
import { ToolCatalogToken, type ToolCatalog } from "@vibeharness/tool";

export type { PluginEntry, PluginManifest, PluginManifestEntry, ReloadResult, PluginReplacementTransaction, RuntimeOptions };

export class AgentRuntime implements ReloadablePluginRuntime {
  constructor(readonly plugins: PluginRuntime) {}

  get kernel() {
    return this.plugins.kernel;
  }

  get<T>(token: ServiceToken<T>): T {
    return this.plugins.get(token);
  }

  has<T>(token: ServiceToken<T>): boolean {
    return this.plugins.has(token);
  }

  run(input: AgentInput): AsyncIterable<AgentEvent> {
    const loop = this.get(AgentLoopToken);
    const capabilities: AgentCapabilities = {
      model: this.get(ModelProviderToken),
      tools: this.get(ToolCatalogToken),
      metaTools: this.get(ToolCatalogToken),
      sessions: this.get(SessionStoreToken),
      context: this.get(ContextManagerToken),
    };
    return loop.run(input, capabilities);
  }

  getFiber(name: string): PluginFiber | undefined {
    return this.plugins.getFiber(name);
  }

  listPlugins(): ReturnType<PluginRuntime["listPlugins"]> {
    return this.plugins.listPlugins();
  }

  addPlugin<Config>(definition: PluginDefinition<Config>, config?: unknown): Promise<PluginFiber<Config> | undefined> {
    return this.plugins.addPlugin(definition, config);
  }

  setPluginEnabled(name: string, enabled: boolean): Promise<void> {
    return this.plugins.setPluginEnabled(name, enabled);
  }

  updatePluginConfig(name: string, config: unknown): Promise<ReloadResult | undefined> {
    return this.plugins.updatePluginConfig(name, config);
  }

  removePlugin(name: string): Promise<void> {
    return this.plugins.removePlugin(name);
  }

  replacePlugin<Config>(name: string, definition: PluginDefinition<Config>, config?: unknown, options: { readonly quiesceTimeoutMs?: number } = {}): Promise<ReloadResult> {
    return this.plugins.replacePlugin(name, definition, config, options);
  }

  createPluginReplacementTransaction<Config>(name: string, definition: PluginDefinition<Config>, config?: unknown, options: { readonly quiesceTimeoutMs?: number } = {}): PluginReplacementTransaction {
    return this.plugins.createPluginReplacementTransaction(name, definition, config, options);
  }

  dispose(): Promise<void> {
    return this.plugins.dispose();
  }
}

export async function createRuntime(options: RuntimeOptions = {}): Promise<AgentRuntime> {
  return new AgentRuntime(await createSystemRuntime(options));
}

export async function createRuntimeFromManifest(
  manifest: PluginManifest,
  registry: ReadonlyMap<string, PluginDefinition<unknown>> | Record<string, PluginDefinition<unknown>>,
): Promise<AgentRuntime> {
  return new AgentRuntime(await createSystemRuntimeFromManifest(manifest, registry));
}

export function getToolCatalog(runtime: AgentRuntime): ToolCatalog {
  return runtime.get(ToolCatalogToken);
}
