import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createServiceToken, type AgentRuntime } from "@vibeharness/sdk";
import {
  createExtensionPlugin,
  extensionPluginName,
} from "./extensionLoader.js";
import { discoverExtensions } from "../Manifest/extensionManifest.js";
import type {
  DiscoveredExtension,
  ExtensionCommand,
  ExtensionCommandInfo,
  ExtensionDescriptor,
  ExtensionHostOptions,
  ExtensionRoot,
} from "../Manifest/extensionTypes.js";

type ExtensionRecord = {
  readonly extension: DiscoveredExtension;
  descriptor: ExtensionDescriptor;
};

export const ExtensionSkillRootsToken = createServiceToken<() => readonly string[]>(
  "vibeharness.agent.extension-skill-roots",
);

/** Discovers local extensions and activates them only after an explicit host request. */
export class ExtensionHost {
  readonly #runtime: AgentRuntime;
  #roots: readonly ExtensionRoot[];
  readonly #options: ExtensionHostOptions;
  readonly #records = new Map<string, ExtensionRecord>();
  readonly #commands = new Map<string, {
    readonly extensionId: string;
    readonly command: ExtensionCommand;
  }>();
  #errors: string[] = [];

  constructor(
    runtime: AgentRuntime,
    roots: readonly ExtensionRoot[],
    options: ExtensionHostOptions = {},
  ) {
    this.#runtime = runtime;
    this.#roots = roots;
    this.#options = options;
  }

  async discover(options: { readonly reloadActive?: boolean } = {}): Promise<void> {
    const result = await discoverExtensions(this.#roots);
    this.#errors = result.errors;
    const discovered = new Set<string>();
    const persistedEnabled = await this.readPersistedEnabled();
    if (options.reloadActive) {
      for (const [id, record] of this.#records) {
        if (!record.descriptor.enabled) continue;
        persistedEnabled.add(id);
        await this.#runtime.removePlugin(extensionPluginName(id)).catch(() => undefined);
        record.descriptor = { ...record.descriptor, enabled: false, state: "disabled" };
      }
    }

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
            commands: [],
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

    for (const id of persistedEnabled) {
      const record = this.#records.get(id);
      if (record && !record.descriptor.enabled) {
        await this.setEnabled(id, true, { persist: false });
      }
    }
  }

  setRoots(roots: readonly ExtensionRoot[]): void {
    this.#roots = roots;
  }

  list(): { readonly extensions: readonly ExtensionDescriptor[]; readonly errors: readonly string[] } {
    return {
      extensions: [...this.#records.values()].map(({ descriptor }) => ({ ...descriptor })),
      errors: [...this.#errors],
    };
  }

  activePluginPaths(): readonly string[] {
    return [...this.#records.values()]
      .filter((record) => record.descriptor.state === "active")
      .map((record) => record.descriptor.path);
  }

  listCommands(): readonly ExtensionCommandInfo[] {
    return [...this.#commands.entries()]
      .map(([name, entry]) => ({
        name,
        ...(entry.command.description === undefined
          ? {}
          : { description: entry.command.description }),
        source: `plugin:${entry.extensionId}` as const,
      }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async resolveCommand(text: string): Promise<string | null> {
    const trimmed = text.trimStart();
    const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (!match) return null;
    const entry = this.#commands.get(match[1]!);
    if (!entry) return null;
    const result = await entry.command.run(match[2] ?? "");
    if (typeof result !== "string") {
      throw new TypeError(`Extension command '/${match[1]}' must return text.`);
    }
    return result;
  }

  async setEnabled(
    id: string,
    enabled: boolean,
    options: { readonly persist?: boolean } = {},
  ): Promise<ExtensionDescriptor> {
    const record = this.#records.get(id);
    if (!record) throw new Error(`Extension '${id}' was not found.`);
    const pluginName = extensionPluginName(id);

    if (!enabled) {
      if (this.#runtime.listPlugins().some((plugin) => plugin.name === pluginName)) {
        await this.#runtime.setPluginEnabled(pluginName, false);
      }
      record.descriptor = { ...record.descriptor, enabled: false, state: "disabled" };
      if (options.persist !== false) await this.persistEnabled();
      return { ...record.descriptor };
    }

    try {
      if (this.#runtime.listPlugins().some((plugin) => plugin.name === pluginName)) {
        await this.#runtime.setPluginEnabled(pluginName, true);
      } else {
        await this.#runtime.addPlugin(await createExtensionPlugin(record.extension, {
          ...(this.#options.storageRoot === undefined
            ? {}
            : { storageRoot: this.#options.storageRoot }),
          onToolsRegistered: (tools) => {
            record.descriptor = { ...record.descriptor, tools };
          },
          onHooksRegistered: (hooks) => {
            record.descriptor = { ...record.descriptor, hooks };
          },
          onCommandsRegistered: (commands) => {
            record.descriptor = { ...record.descriptor, commands };
          },
          onCommandRegistered: (command) => this.registerCommand(id, command),
          onTurnEndRegistered: (handler) => this.#runtime.onRunEnd((event) => handler({
            hook: "turn_end",
            sessionId: event.sessionId,
            turnId: event.runId,
            status: event.status,
            ...(event.error === undefined ? {} : { error: event.error }),
          })),
          onTurnStartRegistered: (handler) => this.#runtime.onRunStart((event) => handler({
            hook: "turn_start",
            sessionId: event.sessionId,
            turnId: event.runId,
            text: event.text,
          })),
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
    if (options.persist !== false) await this.persistEnabled();
    return { ...record.descriptor };
  }

  private async readPersistedEnabled(): Promise<Set<string>> {
    if (!this.#options.statePath) return new Set();
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#options.statePath, "utf8"));
      if (typeof parsed === "object" && parsed !== null && "enabled" in parsed && Array.isArray(parsed.enabled)) {
        return new Set(parsed.enabled.filter((value): value is string => typeof value === "string"));
      }
    } catch {
      // Missing or invalid state file falls back to disabled extensions.
    }
    return new Set();
  }

  private async persistEnabled(): Promise<void> {
    if (!this.#options.statePath) return;
    const enabled = [...this.#records.values()]
      .filter((record) => record.descriptor.enabled)
      .map((record) => record.descriptor.id)
      .sort();
    await mkdir(dirname(this.#options.statePath), { recursive: true });
    const temporary = `${this.#options.statePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ enabled }, null, 2), "utf8");
      await rename(temporary, this.#options.statePath);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    for (const [id, record] of this.#records) {
      if (record.descriptor.enabled) {
        await this.#runtime.removePlugin(extensionPluginName(id)).catch(() => undefined);
      }
    }
    this.#records.clear();
    this.#commands.clear();
  }

  private registerCommand(
    extensionId: string,
    command: ExtensionCommand,
  ): { dispose(): void } {
    if (this.#commands.has(command.name)) {
      throw new Error(`Extension command '/${command.name}' is already registered.`);
    }
    const entry = { extensionId, command };
    this.#commands.set(command.name, entry);
    return {
      dispose: () => {
        if (this.#commands.get(command.name) === entry) {
          this.#commands.delete(command.name);
        }
      },
    };
  }
}
