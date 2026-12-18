import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { definePlugin, type PluginDefinition } from "@vibeharness/system";
import { PluginRuntime } from "@vibeharness/system";
import { ReloadManager, ReloadManagerToken, DevelopmentModuleLoader, type PluginModuleReference, type ReloadManagerOptions } from "@vibeharness/system/hmr";
import { AgentRuntime, type RuntimeOptions } from "./runtime.js";

export interface AgentBundlePluginEntry {
  readonly name: string;
  readonly entry: string;
  readonly exportName?: string;
  readonly version?: string;
  readonly enabled?: boolean;
  readonly config?: unknown;
  readonly dependsOn?: readonly string[];
  readonly watch?: boolean;
}

export interface AgentBundleManifest {
  readonly name: string;
  readonly version: string;
  readonly plugins: readonly AgentBundlePluginEntry[];
}

export interface LoadRuntimeBundleOptions {
  /** Root used to resolve and watch plugin entries when the manifest is stored elsewhere. */
  readonly bundleRoot?: string;
  readonly watch?: boolean;
  readonly runtime?: Omit<RuntimeOptions, "plugins">;
  readonly reload?: Omit<ReloadManagerOptions, "sourceRoot">;
}

export interface LoadedRuntimeBundle {
  readonly manifest: AgentBundleManifest;
  readonly runtime: AgentRuntime;
  readonly reloadManager: ReloadManager;
  dispose(): Promise<void>;
}

interface LoadedEntry {
  readonly entry: AgentBundlePluginEntry;
  readonly reference: PluginModuleReference;
  readonly plugin: PluginDefinition<unknown>;
  readonly dependencies: ReadonlySet<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseManifest(value: unknown): AgentBundleManifest {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.version !== "string" || !Array.isArray(value.plugins)) {
    throw new TypeError("Agent bundle manifest requires name, version, and plugins fields.");
  }
  const plugins = value.plugins.map((raw, index): AgentBundlePluginEntry => {
    if (!isRecord(raw) || typeof raw.name !== "string" || typeof raw.entry !== "string") {
      throw new TypeError(`Agent bundle plugin at index ${index} requires name and entry strings.`);
    }
    const entry: AgentBundlePluginEntry = { name: raw.name, entry: raw.entry };
    if (typeof raw.exportName === "string") Object.assign(entry, { exportName: raw.exportName });
    if (typeof raw.version === "string") Object.assign(entry, { version: raw.version });
    if (typeof raw.enabled === "boolean") Object.assign(entry, { enabled: raw.enabled });
    if (raw.config !== undefined) Object.assign(entry, { config: raw.config });
    if (Array.isArray(raw.dependsOn) && raw.dependsOn.every((name) => typeof name === "string")) {
      Object.assign(entry, { dependsOn: raw.dependsOn as string[] });
    }
    if (typeof raw.watch === "boolean") Object.assign(entry, { watch: raw.watch });
    return entry;
  });
  return { name: value.name, version: value.version, plugins };
}

function resolveBundleEntry(bundleRoot: string, entryPath: string): string {
  const absolutePath = resolve(bundleRoot, entryPath);
  const relativePath = relative(bundleRoot, absolutePath);
  if (isAbsolute(relativePath) || relativePath === ".." || relativePath.startsWith("../") || relativePath.startsWith("..\\")) {
    throw new TypeError(`Bundle entry '${entryPath}' escapes its bundle directory.`);
  }
  return absolutePath;
}

/** Resolves the platform data directory without depending on the Bun runtime namespace. */
function localDataRoot(): string {
  return process.env.LOCALAPPDATA ?? resolve(homedir(), ".local", "share");
}

function resolveBundleConfig(value: unknown, bundleRoot: string): unknown {
  if (typeof value === "string") {
    if (value === "$bundle") return bundleRoot;
    if (value.startsWith("$bundle/")) return resolve(bundleRoot, value.slice("$bundle/".length));
    const workspaceRoot = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd());
    if (value === "$workspace") return workspaceRoot;
    if (value.startsWith("$workspace/")) return resolve(workspaceRoot, value.slice("$workspace/".length));
      if (value === "$localData") return localDataRoot();
      if (value.startsWith("$localData/")) {
        return resolve(localDataRoot(), value.slice("$localData/".length));
      }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => resolveBundleConfig(item, bundleRoot));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveBundleConfig(item, bundleRoot)]));
  return value;
}

function createReloadManagerPlugin(name: string, version: string, manager: ReloadManager): PluginDefinition<ReloadManager> {
  return definePlugin<ReloadManager>({
    name: `${name}.system.reload-manager`,
    version,
    provides: [ReloadManagerToken],
  }, (context) => {
    context.provide(ReloadManagerToken, manager);
    return () => manager.dispose();
  });
}

export async function loadRuntimeBundle(manifestFile: string, options: LoadRuntimeBundleOptions = {}): Promise<LoadedRuntimeBundle> {
  const manifestPath = manifestFile.startsWith("file:") ? fileURLToPath(manifestFile) : resolve(manifestFile);
  const bundleRoot = resolve(options.bundleRoot ?? resolve(manifestPath, ".."));
  const manifest = parseManifest(JSON.parse(await readFile(manifestPath, "utf8")) as unknown);
  const moduleLoader = new DevelopmentModuleLoader();
  const loadedEntries: LoadedEntry[] = [];

  for (const entry of manifest.plugins) {
    if (entry.enabled === false) continue;
    const reference: PluginModuleReference = {
      modulePath: resolveBundleEntry(bundleRoot, entry.entry),
      ...(entry.exportName === undefined ? {} : { exportName: entry.exportName }),
      watchRoot: bundleRoot,
    };
    const loaded = await moduleLoader.loadWithMetadata(reference);
    if (loaded.plugin.name !== entry.name) {
      throw new TypeError(`Manifest expected plugin '${entry.name}', but '${entry.entry}' exports '${loaded.plugin.name}'.`);
    }
    if (entry.version && loaded.plugin.version !== entry.version) {
      throw new TypeError(`Manifest expected '${entry.name}@${entry.version}', but source exports '${loaded.plugin.version}'.`);
    }
    loadedEntries.push({ entry, reference, plugin: loaded.plugin, dependencies: loaded.dependencies });
  }

  const composition = await PluginRuntime.create({
    ...options.runtime,
    plugins: loadedEntries.map(({ entry, plugin }) => ({
      plugin,
      ...(entry.config === undefined ? {} : { config: resolveBundleConfig(entry.config, bundleRoot) }),
      ...(entry.dependsOn === undefined ? {} : { dependsOn: entry.dependsOn }),
    })),
  });
  const runtime = new AgentRuntime(composition);
  const reloadManager = new ReloadManager(composition, {
    ...options.reload,
    sourceRoot: bundleRoot,
  });

  try {
    await composition.addPlugin(createReloadManagerPlugin(manifest.name, manifest.version, reloadManager));
    for (const { entry, reference, dependencies } of loadedEntries) {
      reloadManager.track(entry.name, reference, dependencies);
      if (options.watch !== false && entry.watch !== false) reloadManager.watch(entry.name, reference);
    }
  } catch (error) {
    await composition.dispose();
    throw error;
  }

  return {
    manifest,
    runtime,
    reloadManager,
    dispose: () => runtime.dispose(),
  };
}
