import { mkdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PluginDefinition } from "../plugin.js";

let loadSequence = 0;

export interface PluginModuleReference {
  readonly modulePath: string;
  readonly exportName?: string;
  readonly watchRoot?: string;
}

export interface LoadedPluginModule {
  readonly plugin: PluginDefinition<unknown>;
  readonly modulePath: string;
  readonly dependencies: ReadonlySet<string>;
}

export class DevelopmentModuleLoader {
  async load(reference: PluginModuleReference): Promise<PluginDefinition<unknown>> {
    return (await this.loadWithMetadata(reference)).plugin;
  }

  async loadWithMetadata(reference: PluginModuleReference): Promise<LoadedPluginModule> {
    if (typeof Bun === "undefined") {
      throw new Error("Plugin source bundling requires Bun 1.4 or newer.");
    }
    const sourcePath = reference.modulePath.startsWith("file:")
      ? fileURLToPath(reference.modulePath)
      : resolve(reference.modulePath);
    const bundleRoot = resolve(reference.watchRoot ?? dirname(sourcePath));
    const cacheDirectory = resolve(bundleRoot, ".vibeharness-cache");
    await mkdir(cacheDirectory, { recursive: true });

    const build = await Bun.build({
      entrypoints: [sourcePath],
      outdir: cacheDirectory,
      root: bundleRoot,
      naming: `${basename(sourcePath, ".ts")}-[hash].js`,
      target: "bun",
      format: "esm",
      packages: "external",
      metafile: true,
      sourcemap: "none",
      throw: true,
    });
    const output = build.outputs.find((entry) => entry.kind === "entry-point");
    if (!output) throw new Error(`Bun did not emit an entry point for '${sourcePath}'.`);

    const loaded: unknown = await import(pathToFileURL(resolve(output.path)).href + `?v=${++loadSequence}`);
    if (!loaded || typeof loaded !== "object") throw new TypeError(`Module '${reference.modulePath}' did not export a plugin object.`);
    const moduleExports = loaded as Record<string, unknown>;
    const candidate = reference.exportName ? moduleExports[reference.exportName] : moduleExports.default ?? moduleExports.plugin;
    if (!candidate || typeof candidate !== "object") throw new TypeError(`Module '${reference.modulePath}' has no plugin export.`);
    const dependencies = new Set<string>([sourcePath]);
    for (const inputPath of Object.keys(build.metafile?.inputs ?? {})) {
      dependencies.add(resolve(bundleRoot, isAbsolute(inputPath) ? inputPath : inputPath));
    }
    return { plugin: candidate as PluginDefinition<unknown>, modulePath: sourcePath, dependencies };
  }
}
