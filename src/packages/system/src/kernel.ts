import { VibeHarnessError } from "./errors.js";
import { EventBus } from "./event-bus.js";
import type { PluginDefinition } from "./plugin.js";
import { PluginFiber } from "./plugin-fiber.js";
import { ServiceRegistry } from "./service-registry.js";

export interface KernelOptions {
  readonly cleanupTimeoutMs?: number;
  readonly onError?: (error: unknown) => void;
}

export class PluginKernel {
  readonly services = new ServiceRegistry();
  readonly events = new EventBus();
  readonly cleanupTimeoutMs: number;
  readonly onError: (error: unknown) => void;
  #sequence = 0;

  constructor(options: KernelOptions = {}) {
    this.cleanupTimeoutMs = options.cleanupTimeoutMs ?? 5_000;
    this.onError = options.onError ?? ((error) => console.error("[vibeharness] asynchronous plugin error", error));
  }

  createFiber<Config>(plugin: PluginDefinition<Config>, config?: unknown, parent?: PluginFiber): PluginFiber<Config> {
    this.validateDefinition(plugin);
    return new PluginFiber(this, plugin, config, parent, `${plugin.name}#${++this.#sequence}`);
  }

  async mount<Config>(plugin: PluginDefinition<Config>, config?: unknown, parent?: PluginFiber): Promise<PluginFiber<Config>> {
    const fiber = this.createFiber(plugin, config, parent);
    await fiber.prepare();
    await fiber.commit();
    if (parent) parent.attachChild(fiber);
    return fiber;
  }

  async mountChild<Config>(plugin: PluginDefinition<Config>, config: unknown, parent: PluginFiber): Promise<PluginFiber<Config>> {
    return this.mount(plugin, config, parent);
  }

  validateDefinition(plugin: PluginDefinition<unknown>): void {
    if (!plugin || typeof plugin !== "object" || typeof plugin.apply !== "function" || !plugin.name?.trim() || !plugin.version?.trim()) {
      throw new VibeHarnessError("INVALID_PLUGIN", "A plugin must declare a non-empty name and version and an apply function.");
    }
    const provides = plugin.provides ?? [];
    if (new Set(provides.map((token) => token.key)).size !== provides.length) throw new VibeHarnessError("INVALID_PLUGIN", `Plugin '${plugin.name}' declares a service more than once.`, { plugin: plugin.name });
    const required = plugin.inject ?? [];
    if (new Set(required.map((token) => token.key)).size !== required.length) throw new VibeHarnessError("INVALID_PLUGIN", `Plugin '${plugin.name}' declares a dependency more than once.`, { plugin: plugin.name });
    const optionalKeys = new Set((plugin.optionalInject ?? []).map((token) => token.key));
    if (required.some((token) => optionalKeys.has(token.key))) throw new VibeHarnessError("INVALID_PLUGIN", `Plugin '${plugin.name}' marks a service as both required and optional.`, { plugin: plugin.name });
  }
}
