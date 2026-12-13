import type { AgentRuntime } from "@vibeharness/sdk";
import {
  createExtensionPlugin,
  extensionPluginName,
} from "./extensionLoader.js";
import { discoverExtensions } from "../Manifest/extensionManifest.js";
import type {
  DiscoveredExtension,
  ExtensionDescriptor,
  ExtensionRoot,
} from "../Manifest/extensionTypes.js";

type ExtensionRecord = {
  readonly extension: DiscoveredExtension;
  descriptor: ExtensionDescriptor;
};

/** Discovers local extensions and activates them only after an explicit host request. */
export class ExtensionHost {
  readonly #runtime: AgentRuntime;
  readonly #roots: readonly ExtensionRoot[];
  readonly #records = new Map<string, ExtensionRecord>();
  #errors: string[] = [];

  constructor(runtime: AgentRuntime, roots: readonly ExtensionRoot[]) {
    this.#runtime = runtime;
    this.#roots = roots;
  }

  async discover(): Promise<void> {
    const result = await discoverExtensions(this.#roots);
    this.#errors = result.errors;
    const discovered = new Set<string>();

    for (const extension of result.extensions) {
      const id = extension.manifest.id;
      discovered.add(id);
      const previous = this.#records.get(id);
      if (previous?.descriptor.enabled) continue;
      this.#records.set(id, {
        extension,
        descriptor: previous
          ? {
            ...previous.descriptor,
            name: extension.manifest.name,
            version: extension.manifest.version,
            source: extension.source,
            path: extension.path,
          }
          : {
            id,
            name: extension.manifest.name,
            version: extension.manifest.version,
            source: extension.source,
            path: extension.path,
            enabled: false,
            state: "disabled",
            tools: [],
            hooks: [],
          },
      });
    }

    for (const [id, record] of this.#records) {
      if (discovered.has(id)) continue;
      if (record.descriptor.enabled) {
        await this.#runtime.removePlugin(extensionPluginName(id));
      }
      this.#records.delete(id);
    }
  }

  list(): { readonly extensions: readonly ExtensionDescriptor[]; readonly errors: readonly string[] } {
    return {
      extensions: [...this.#records.values()].map(({ descriptor }) => ({ ...descriptor })),
      errors: [...this.#errors],
    };
  }

  async setEnabled(id: string, enabled: boolean): Promise<ExtensionDescriptor> {
    const record = this.#records.get(id);
    if (!record) throw new Error(`Extension '${id}' was not found.`);
    const pluginName = extensionPluginName(id);

    if (!enabled) {
      if (this.#runtime.listPlugins().some((plugin) => plugin.name === pluginName)) {
        await this.#runtime.setPluginEnabled(pluginName, false);
      }
      record.descriptor = { ...record.descriptor, enabled: false, state: "disabled" };
      return { ...record.descriptor };
    }

    try {
      if (this.#runtime.listPlugins().some((plugin) => plugin.name === pluginName)) {
        await this.#runtime.setPluginEnabled(pluginName, true);
      } else {
        await this.#runtime.addPlugin(await createExtensionPlugin(record.extension, {
          onToolsRegistered: (tools) => {
            record.descriptor = { ...record.descriptor, tools };
          },
          onHooksRegistered: (hooks) => {
            record.descriptor = { ...record.descriptor, hooks };
          },
        }));
      }
      record.descriptor = {
        ...record.descriptor,
        enabled: true,
        state: "active",
      };
      const { error: _error, ...activeDescriptor } = record.descriptor;
      record.descriptor = activeDescriptor;
    } catch (error) {
      record.descriptor = {
        ...record.descriptor,
        enabled: false,
        state: "failed",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return { ...record.descriptor };
  }

  async dispose(): Promise<void> {
    for (const [id, record] of this.#records) {
      if (record.descriptor.enabled) {
        await this.#runtime.removePlugin(extensionPluginName(id)).catch(() => undefined);
      }
    }
    this.#records.clear();
  }
}
