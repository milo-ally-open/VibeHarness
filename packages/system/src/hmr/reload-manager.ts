import { isAbsolute, relative, resolve } from "node:path";
import { createServiceToken } from "../service-token.js";
import type { PluginDefinition } from "../plugin.js";
import type { ReloadResult, ReloadablePluginRuntime } from "../plugin-replacement.js";
import { DevelopmentModuleLoader, type PluginModuleReference } from "./module-loader.js";
import { ManagedReloadTransaction, type ReloadTransaction } from "./transaction.js";
import { watchDirectory, type WatchHandle, type WatchOptions } from "./watcher.js";

export interface ReloadManagerOptions {
  readonly loader?: DevelopmentModuleLoader;
  readonly sourceRoot?: string;
  readonly onDiagnostic?: (error: unknown, pluginName: string) => void;
}

export interface ManagedPluginReference {
  readonly reference: PluginModuleReference;
  readonly dependencies: ReadonlySet<string>;
}

export const ReloadManagerToken = createServiceToken<ReloadManager>("system.reload-manager");

export class ReloadManager {
  readonly #runtime: ReloadablePluginRuntime;
  readonly #loader: DevelopmentModuleLoader;
  readonly #onDiagnostic: (error: unknown, pluginName: string) => void;
  readonly #watchers = new Map<string, WatchHandle>();
  readonly #references = new Map<string, ManagedPluginReference>();
  readonly #sourceRoot?: string;

  constructor(runtime: ReloadablePluginRuntime, options: ReloadManagerOptions = {}) {
    this.#runtime = runtime;
    this.#loader = options.loader ?? new DevelopmentModuleLoader();
    this.#onDiagnostic = options.onDiagnostic ?? ((error, pluginName) => console.error(`[vibeharness:hmr] ${pluginName}`, error));
    if (options.sourceRoot) this.#sourceRoot = resolve(options.sourceRoot);
  }

  track(name: string, reference: PluginModuleReference, dependencies: ReadonlySet<string>): void {
    this.#references.set(name, { reference, dependencies: new Set(dependencies) });
  }

  createTransaction<Config>(name: string, candidate: PluginDefinition<Config>, config?: unknown, quiesceTimeoutMs?: number): ReloadTransaction {
    return new ManagedReloadTransaction(this.#runtime.createPluginReplacementTransaction(name, candidate, config, {
      ...(quiesceTimeoutMs === undefined ? {} : { quiesceTimeoutMs }),
    }));
  }

  async reload(name: string, candidate?: PluginDefinition<unknown>, reference?: PluginModuleReference): Promise<ReloadResult> {
    try {
      const tracked = this.#references.get(name);
      const selectedReference = reference ?? tracked?.reference;
      const loaded = !candidate && selectedReference ? await this.#loader.loadWithMetadata(selectedReference) : undefined;
      const plugin = candidate ?? loaded?.plugin;
      if (!plugin) throw new TypeError("Provide a plugin candidate or a tracked module reference.");
      const transaction = this.createTransaction(name, plugin);
      await transaction.prepare();
      await transaction.validate();
      const result = await transaction.commit();
      if (selectedReference && loaded) this.track(name, selectedReference, loaded.dependencies);
      return result;
    } catch (error) {
      this.#onDiagnostic(error, name);
      throw error;
    }
  }

  watch(name: string, reference: PluginModuleReference, options: WatchOptions = {}): WatchHandle {
    this.unwatch(name);
    const root = resolve(reference.watchRoot ?? this.#sourceRoot ?? resolve(reference.modulePath, ".."));
    const managedReference = { ...reference, watchRoot: root };
    const handle = watchDirectory(root, async (changedPath) => {
      const tracked = this.#references.get(name);
      const affected = tracked
        ? tracked.dependencies.has(resolve(changedPath))
        : resolve(changedPath) === resolve(managedReference.modulePath);
      if (!affected) return;
      try {
        await this.reload(name, undefined, managedReference);
      } catch {
        // The diagnostic callback records failure; the active plugin remains in service.
      }
    }, {
      ...options,
      onError: (error) => this.#onDiagnostic(error, name),
      filter: (path) => {
        const normalized = path.replaceAll("\\", "/");
        return !normalized.includes("/.vibeharness-cache/") && !normalized.includes("/node_modules/") && !normalized.includes("/dist/") && /\.(?:[cm]?tsx?|jsx?)$/i.test(path) && (options.filter?.(path) ?? true);
      },
    });
    this.#watchers.set(name, handle);
    return handle;
  }

  async add(name: string, reference: PluginModuleReference, config?: unknown, options: { readonly watch?: boolean } = {}): Promise<void> {
    this.#assertInsideSourceRoot(reference.modulePath);
    const managedReference = { ...reference, ...(reference.watchRoot === undefined && this.#sourceRoot ? { watchRoot: this.#sourceRoot } : {}) };
    const loaded = await this.#loader.loadWithMetadata(managedReference);
    if (loaded.plugin.name !== name) throw new TypeError(`Plugin module '${reference.modulePath}' exports '${loaded.plugin.name}', expected '${name}'.`);
    await this.#runtime.addPlugin(loaded.plugin, config);
    this.track(name, managedReference, loaded.dependencies);
    if (options.watch !== false) this.watch(name, managedReference);
  }

  async remove(name: string): Promise<void> {
    this.unwatch(name);
    this.#references.delete(name);
    await this.#runtime.removePlugin(name);
  }

  async reloadAffectedBy(filePath: string): Promise<readonly string[]> {
    const changedPath = resolve(filePath);
    const names = [...this.#references.entries()]
      .filter(([, entry]) => entry.dependencies.has(changedPath))
      .map(([name]) => name);
    for (const name of names) await this.reload(name);
    return names;
  }

  list(): readonly { name: string; version: string; state: string; enabled: boolean; source?: string; watched: boolean }[] {
    return this.#runtime.listPlugins().map((plugin) => {
      const source = this.#references.get(plugin.name)?.reference.modulePath;
      return { ...plugin, ...(source === undefined ? {} : { source }), watched: this.#watchers.has(plugin.name) };
    });
  }

  unwatch(name: string): void {
    this.#watchers.get(name)?.close();
    this.#watchers.delete(name);
  }

  dispose(): void {
    for (const watcher of this.#watchers.values()) watcher.close();
    this.#watchers.clear();
    this.#references.clear();
  }

  #assertInsideSourceRoot(filePath: string): void {
    if (!this.#sourceRoot) return;
    const relativePath = relative(this.#sourceRoot, resolve(filePath));
    if (isAbsolute(relativePath) || relativePath === ".." || relativePath.startsWith("../") || relativePath.startsWith("..\\")) {
      throw new TypeError(`Plugin source '${filePath}' is outside the configured source root.`);
    }
  }
}
