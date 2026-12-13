import { DuplicateServiceError, MissingServiceError, VibeHarnessError } from "./errors.js";
import { createEventToken } from "./event-token.js";
import { PluginKernel } from "./kernel.js";
import type { PluginDefinition } from "./plugin.js";
import type { PluginFiber } from "./plugin-fiber.js";
import { createServiceToken, type ServiceToken } from "./service-token.js";
import type { PluginReplacementTransaction, ReloadResult, ReloadablePluginRuntime } from "./plugin-replacement.js";
import type { PluginManifest, PluginManifestEntry } from "./plugin-manifest.js";

export type { PluginReplacementTransaction, ReloadResult } from "./plugin-replacement.js";

export interface PluginEntry<Config = unknown> {
  readonly plugin: PluginDefinition<Config>;
  readonly config?: unknown;
  readonly enabled?: boolean;
  readonly dependsOn?: readonly string[];
}

export interface RuntimeOptions {
  readonly plugins?: readonly PluginEntry[];
  readonly cleanupTimeoutMs?: number;
  readonly onError?: (error: unknown) => void;
}

export interface PluginReloadedPayload {
  readonly name: string;
  readonly previousVersion: string;
  readonly version: string;
  readonly reloadedAt: Date;
}

export const PluginReloadedEvent = createEventToken<PluginReloadedPayload, void, "emit">("runtime.plugin-reloaded", "emit");

export const PluginRuntimeToken = createServiceToken<PluginRuntime>("system.plugin-runtime");

interface PluginRecord {
  definition: PluginDefinition<unknown>;
  config: unknown;
  enabled: boolean;
  fiber: PluginFiber | undefined;
  dependsOn: readonly string[];
}

export class PluginRuntime implements ReloadablePluginRuntime {
  readonly kernel: PluginKernel;
  readonly #plugins = new Map<string, PluginRecord>();
  readonly #activationOrder: string[] = [];
  readonly #reloadLocks = new Set<string>();
  #disposed = false;

  private constructor(options: RuntimeOptions) {
    this.kernel = new PluginKernel({
      ...(options.cleanupTimeoutMs === undefined ? {} : { cleanupTimeoutMs: options.cleanupTimeoutMs }),
      ...(options.onError === undefined ? {} : { onError: options.onError }),
    });
  }

  static async create(options: RuntimeOptions = {}): Promise<PluginRuntime> {
    const runtime = new PluginRuntime(options);
    for (const entry of options.plugins ?? []) {
      runtime.#addRecord(entry.plugin, entry.config, entry.enabled !== false, entry.dependsOn);
    }
    runtime.#validateComposition();
    await runtime.#reconcile();
    return runtime;
  }

  get<T>(token: ServiceToken<T>): T {
    const value = this.kernel.services.get(token);
    if (value === undefined) throw new MissingServiceError(token.id);
    return value;
  }

  has<T>(token: ServiceToken<T>): boolean {
    return this.kernel.services.has(token as ServiceToken<unknown>);
  }

  getFiber(name: string): PluginFiber | undefined {
    return this.#plugins.get(name)?.fiber;
  }

  listPlugins(): readonly { name: string; version: string; state: string; enabled: boolean }[] {
    return [...this.#plugins.entries()].map(([name, record]) => ({
      name,
      version: record.definition.version,
      state: record.fiber?.state ?? "pending",
      enabled: record.enabled,
    }));
  }

  async addPlugin<Config>(plugin: PluginDefinition<Config>, config?: unknown): Promise<PluginFiber<Config> | undefined> {
    this.#assertOpen();
    this.#addRecord(plugin, config, true);
    this.#validateComposition();
    await this.#reconcile();
    return this.#plugins.get(plugin.name)?.fiber as PluginFiber<Config> | undefined;
  }

  async setPluginEnabled(name: string, enabled: boolean): Promise<void> {
    this.#assertOpen();
    const record = this.#plugins.get(name);
    if (!record) throw new VibeHarnessError("INVALID_PLUGIN", `Plugin '${name}' is not in the composition.`, { plugin: name });
    if (record.enabled === enabled) return;
    if (enabled) {
      record.enabled = true;
      this.#validateComposition();
      await this.#reconcile();
      return;
    }
    const affected = this.#dependentClosure(name);
    await this.#disposeAffected(affected);
    record.enabled = false;
    await this.#reconcile();
  }

  async updatePluginConfig(name: string, config: unknown): Promise<ReloadResult | undefined> {
    this.#assertOpen();
    const record = this.#plugins.get(name);
    if (!record) throw new VibeHarnessError("INVALID_PLUGIN", `Plugin '${name}' is not in the composition.`, { plugin: name });
    const validationFiber = this.kernel.createFiber(record.definition, config);
    await validationFiber.dispose();
    if (record.fiber?.state === "active") return this.replacePlugin(name, record.definition, config);
    record.config = config;
    await this.#reconcile();
    return undefined;
  }

  async removePlugin(name: string): Promise<void> {
    this.#assertOpen();
    const target = this.#plugins.get(name);
    if (!target) return;
    const affected = this.#dependentClosure(name);
    await this.#disposeAffected(affected);
    this.#plugins.delete(name);
    await this.#reconcile();
  }

  async replacePlugin<Config>(name: string, definition: PluginDefinition<Config>, config?: unknown, options: { readonly quiesceTimeoutMs?: number } = {}): Promise<ReloadResult> {
    const transaction = this.createPluginReplacementTransaction(name, definition, config, options);
    try {
      await transaction.prepare();
      await transaction.validate();
      return await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      if (error instanceof VibeHarnessError && error.code === "RELOAD_FAILED") throw error;
      throw new VibeHarnessError("RELOAD_FAILED", `Replacement of '${name}' was rolled back.`, { plugin: name, cause: error });
    }
  }

  createPluginReplacementTransaction<Config>(name: string, definition: PluginDefinition<Config>, config?: unknown, options: { readonly quiesceTimeoutMs?: number } = {}): PluginReplacementTransaction {
    this.#assertOpen();
    this.kernel.validateDefinition(definition);
    if (definition.name !== name) throw new VibeHarnessError("RELOAD_FAILED", `Replacement plugin name '${definition.name}' does not match '${name}'.`, { plugin: name });
    let phase: "new" | "prepared" | "validated" | "committed" | "rolled_back" = "new";
    let candidate: PluginFiber | undefined;
    let previous: PluginFiber | undefined;
    let record: PluginRecord | undefined;
    let dependentNames: string[] = [];
    const quiescedDependents: PluginFiber[] = [];
    let locked = false;
    const releaseLock = (): void => {
      if (locked) this.#reloadLocks.delete(name);
      locked = false;
    };
    return {
      prepare: async () => {
        if (phase !== "new") throw new VibeHarnessError("INVALID_LIFECYCLE", `Reload transaction for '${name}' is already ${phase}.`);
        if (this.#reloadLocks.has(name)) throw new VibeHarnessError("RELOAD_FAILED", `A reload of '${name}' is already in progress.`, { plugin: name });
        const currentRecord = this.#plugins.get(name);
        const active = currentRecord?.fiber;
        if (!currentRecord || !active || active.state !== "active") throw new VibeHarnessError("RELOAD_FAILED", `Plugin '${name}' is not active and cannot be reloaded.`, { plugin: name });
        const previousProvides = new Set((currentRecord.definition.provides ?? []).map((token) => token.key));
        const nextProvides = new Set((definition.provides ?? []).map((token) => token.key));
        if (previousProvides.size !== nextProvides.size || [...previousProvides].some((key) => !nextProvides.has(key))) {
          throw new VibeHarnessError("RELOAD_FAILED", `Plugin '${name}' changed its provided service contract; update the composition separately.`, { plugin: name });
        }
        this.#reloadLocks.add(name);
        locked = true;
        record = currentRecord;
        previous = active;
        const affected = this.#dependentClosure(name);
        affected.delete(name);
        dependentNames = this.#activationOrder.filter((pluginName) => affected.has(pluginName)).reverse();
        candidate = this.kernel.createFiber(definition, config === undefined ? currentRecord.config : config);
        try {
          await candidate.prepare();
          phase = "prepared";
        } catch (error) {
          throw new VibeHarnessError("RELOAD_FAILED", `Candidate version of '${name}' failed initialization; the active plugin remains unchanged.`, { plugin: name, cause: error });
        }
      },
      validate: async () => {
        if (phase !== "prepared" || !candidate || !previous) throw new VibeHarnessError("INVALID_LIFECYCLE", `Reload transaction for '${name}' must be prepared before validation.`);
        candidate.validateCommit(previous);
        phase = "validated";
      },
      commit: async () => {
        if (phase !== "validated" || !candidate || !previous || !record) throw new VibeHarnessError("INVALID_LIFECYCLE", `Reload transaction for '${name}' must be validated before commit.`);
        for (const dependentName of dependentNames) {
          const dependent = this.#plugins.get(dependentName)?.fiber;
          if (dependent?.state === "active") {
            await dependent.quiesce(options.quiesceTimeoutMs ?? 5_000);
            quiescedDependents.push(dependent);
          }
        }
        await previous.quiesce(options.quiesceTimeoutMs ?? 5_000);
        await candidate.commit(previous);
        record.definition = definition as PluginDefinition<unknown>;
        record.config = config === undefined ? record.config : config;
        record.fiber = candidate;
        for (const dependentName of dependentNames) {
          const dependentRecord = this.#plugins.get(dependentName);
          if (dependentRecord?.fiber) {
            try {
              await dependentRecord.fiber.dispose();
            } catch (error) {
              this.kernel.onError(error);
            }
            dependentRecord.fiber = undefined;
          }
          const index = this.#activationOrder.indexOf(dependentName);
          if (index >= 0) this.#activationOrder.splice(index, 1);
        }
        let cleanupError: unknown;
        try {
          await previous.dispose();
        } catch (error) {
          cleanupError = error;
          this.kernel.onError(error);
        }
        try {
          await this.#reconcile();
        } catch (error) {
          this.kernel.onError(error);
        }
        phase = "committed";
        releaseLock();
        try {
          await this.kernel.events.dispatch(PluginReloadedEvent, {
            name,
            previousVersion: previous.identity.version,
            version: candidate.identity.version,
            reloadedAt: new Date(),
          });
        } catch (error) {
          this.kernel.onError(error);
        }
        return { fiber: candidate, ...(cleanupError === undefined ? {} : { cleanupError }) };
      },
      rollback: async () => {
        if (phase === "committed" || phase === "rolled_back") return;
        phase = "rolled_back";
        releaseLock();
        if (previous?.state === "quiescing") previous.resume();
        for (const dependent of [...quiescedDependents].reverse()) {
          if (dependent.state === "quiescing") dependent.resume();
        }
        if (candidate) {
          try {
            await candidate.dispose();
          } catch (error) {
            this.kernel.onError(error);
          }
        }
      },
    };
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    const failures: unknown[] = [];
    for (const name of [...this.#activationOrder].reverse()) {
      const fiber = this.#plugins.get(name)?.fiber;
      if (fiber) {
        try {
          await fiber.dispose();
        } catch (error) {
          failures.push(error);
        }
      }
    }
    this.#activationOrder.length = 0;
    this.#plugins.clear();
    if (failures.length) throw new AggregateError(failures, "Runtime disposal failed.");
  }

  async #reconcile(): Promise<void> {
    const ordered = this.#topologicalOrder();
    let madeProgress = true;
    while (madeProgress) {
      madeProgress = false;
      for (const name of ordered) {
        const record = this.#plugins.get(name);
        if (!record || !record.enabled || record.fiber) continue;
        const requirements = record.definition.inject ?? [];
        if (requirements.some((token) => !this.kernel.services.has(token as ServiceToken<unknown>))) continue;
        if (record.dependsOn.some((dependency) => this.#plugins.get(dependency)?.fiber?.state !== "active")) continue;
        const fiber = this.kernel.createFiber(record.definition, record.config);
        record.fiber = fiber;
        try {
          await fiber.prepare();
          await fiber.commit();
        } catch (error) {
          record.fiber = undefined;
          throw error;
        }
        this.#activationOrder.push(name);
        madeProgress = true;
      }
    }
  }

  #addRecord<Config>(plugin: PluginDefinition<Config>, config: unknown, enabled: boolean, dependsOn: readonly string[] = []): void {
    this.kernel.validateDefinition(plugin);
    if (this.#plugins.has(plugin.name)) throw new VibeHarnessError("INVALID_PLUGIN", `Plugin '${plugin.name}' is already present in the composition.`, { plugin: plugin.name });
    this.#plugins.set(plugin.name, { definition: plugin as PluginDefinition<unknown>, config, enabled, fiber: undefined, dependsOn: [...dependsOn] });
  }

  #validateComposition(): void {
    const providers = new Map<symbol, string>();
    for (const [name, record] of this.#plugins) {
      if (!record.enabled) continue;
      for (const token of record.definition.provides ?? []) {
        const previous = providers.get(token.key);
        if (previous) throw new DuplicateServiceError(token.id);
        providers.set(token.key, name);
      }
    }
    this.#topologicalOrder();
  }

  #topologicalOrder(): string[] {
    const providerByToken = new Map<symbol, string>();
    for (const [name, record] of this.#plugins) {
      if (!record.enabled) continue;
      for (const token of record.definition.provides ?? []) providerByToken.set(token.key, name);
    }
    const visited = new Set<string>();
    const visiting: string[] = [];
    const order: string[] = [];
    const visit = (name: string): void => {
      if (visited.has(name)) return;
      const cycleAt = visiting.indexOf(name);
      if (cycleAt >= 0) {
        const cycle = [...visiting.slice(cycleAt), name].join(" -> ");
        throw new VibeHarnessError("DEPENDENCY_CYCLE", `Plugin dependency cycle detected: ${cycle}.`);
      }
      const record = this.#plugins.get(name);
      if (!record || !record.enabled) return;
      visiting.push(name);
      for (const token of record.definition.inject ?? []) {
        const provider = providerByToken.get(token.key);
        if (provider) visit(provider);
      }
      for (const dependency of record.dependsOn) visit(dependency);
      visiting.pop();
      visited.add(name);
      order.push(name);
    };
    for (const [name, record] of this.#plugins) if (record.enabled) visit(name);
    return order;
  }

  #dependentClosure(name: string): Set<string> {
    const target = this.#plugins.get(name);
    const affected = new Set<string>([name]);
    const tokens = new Set((target?.definition.provides ?? []).map((token) => token.key));
    let changed = true;
    while (changed) {
      changed = false;
      for (const [candidateName, record] of this.#plugins) {
        if (affected.has(candidateName) || !record.enabled) continue;
        if (record.dependsOn.includes(name) || [...(record.definition.inject ?? []), ...(record.definition.optionalInject ?? [])].some((token) => tokens.has(token.key))) {
          affected.add(candidateName);
          for (const provided of record.definition.provides ?? []) tokens.add(provided.key);
          changed = true;
        }
      }
    }
    return affected;
  }

  async #disposeAffected(affected: ReadonlySet<string>): Promise<void> {
    const orderedNames = [...this.#activationOrder].reverse().filter((pluginName) => affected.has(pluginName));
    const quiesced: PluginFiber[] = [];
    try {
      for (const pluginName of orderedNames) {
        const fiber = this.#plugins.get(pluginName)?.fiber;
        if (fiber?.state === "active") {
          await fiber.quiesce();
          quiesced.push(fiber);
        }
      }
    } catch (error) {
      for (const fiber of [...quiesced].reverse()) if (fiber.state === "quiescing") fiber.resume();
      throw error;
    }

    const failures: unknown[] = [];
    for (const pluginName of orderedNames) {
      const record = this.#plugins.get(pluginName);
      if (record?.fiber) {
        try {
          await record.fiber.dispose();
        } catch (error) {
          failures.push(error);
        }
        record.fiber = undefined;
      }
      const index = this.#activationOrder.indexOf(pluginName);
      if (index >= 0) this.#activationOrder.splice(index, 1);
    }
    if (failures.length > 0) throw new AggregateError(failures, "One or more plugins failed while being removed from the runtime.");
  }

  #assertOpen(): void {
    if (this.#disposed) throw new VibeHarnessError("INVALID_LIFECYCLE", "The runtime has been disposed.");
  }
}

export async function createPluginRuntime(options: RuntimeOptions = {}): Promise<PluginRuntime> {
  return PluginRuntime.create(options);
}

export async function createPluginRuntimeFromManifest(manifest: PluginManifest, registry: ReadonlyMap<string, PluginDefinition<unknown>> | Record<string, PluginDefinition<unknown>>): Promise<PluginRuntime> {
  const names = new Set(manifest.plugins.map((entry) => entry.name));
  for (const entry of manifest.plugins) {
    if (entry.enabled === false) continue;
    const missingDependency = entry.dependsOn?.find((dependency) => !names.has(dependency) || manifest.plugins.find((candidate) => candidate.name === dependency)?.enabled === false);
    if (missingDependency) throw new VibeHarnessError("INVALID_PLUGIN", `Manifest plugin '${entry.name}' depends on missing plugin '${missingDependency}'.`);
  }
  const entries: PluginEntry[] = manifest.plugins
    .map((entry: PluginManifestEntry) => {
      const plugin = registry instanceof Map ? registry.get(entry.name) : (registry as Record<string, PluginDefinition<unknown>>)[entry.name];
      if (!plugin) throw new VibeHarnessError("INVALID_PLUGIN", `Manifest plugin '${entry.name}' is not registered.`);
      if (entry.version && plugin.version !== entry.version) throw new VibeHarnessError("INVALID_PLUGIN", `Manifest requested '${entry.name}@${entry.version}', but '${plugin.version}' is registered.`);
      return { plugin, enabled: entry.enabled !== false, ...(entry.config === undefined ? {} : { config: entry.config }), ...(entry.dependsOn === undefined ? {} : { dependsOn: entry.dependsOn }) };
    });
  return createPluginRuntime({ plugins: entries });
}

