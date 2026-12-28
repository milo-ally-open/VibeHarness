import { mkdir, readdir, unlink } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PluginDefinition } from "../plugin.js";

let loadSequence = 0;
const processBuildNonce = randomUUID().replaceAll("-", "").slice(0, 12);
const cleanedCacheDirectories = new Set<string>();
const cacheCleanupInFlight = new Map<string, Promise<void>>();

function canonicalPath(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

function metafileInputPath(input: string): string {
  // Bun reports inputs relative to the process directory, including paths such
  // as ../../../C:/Users/... when the source lives on another Windows drive.
  const normalized = input.replaceAll("\\", "/");
  const windowsAbsolute = /^(?:\.\.\/)*([a-z]:\/.*)$/i.exec(normalized)?.[1];
  return resolve(windowsAbsolute ?? normalized);
}

async function pruneAbandonedBundles(cacheDirectory: string): Promise<void> {
  if (cleanedCacheDirectories.has(cacheDirectory)) return;
  const inFlight = cacheCleanupInFlight.get(cacheDirectory);
  if (inFlight) return inFlight;

  const cleanup = (async () => {
    try {
      const entries = await readdir(cacheDirectory, { withFileTypes: true });
      const filesByOwner = new Map<number, string[]>();
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        // Only prune artifacts created by the process-scoped naming scheme.
        // Legacy/unowned files are retained because an older live runtime may
        // still have a lazy import that references them.
        const match = /-(\d+)-\d+-[^/\\]+\.js$/.exec(entry.name);
        if (!match) continue;
        const ownerPid = Number(match[1]);
        if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0 || ownerPid === process.pid) continue;
        const files = filesByOwner.get(ownerPid) ?? [];
        files.push(resolve(cacheDirectory, entry.name));
        filesByOwner.set(ownerPid, files);
      }

      for (const [ownerPid, files] of filesByOwner) {
        let ownerIsAlive = true;
        try {
          process.kill(ownerPid, 0);
        } catch (error) {
          ownerIsAlive = !(error && typeof error === "object" && "code" in error
            && error.code === "ESRCH");
        }
        if (ownerIsAlive) continue;

        // Keep deletion best-effort and bounded so a cache permission problem
        // never prevents plugin loading. The exact output paths come only
        // from direct children returned by readdir above.
        for (let offset = 0; offset < files.length; offset += 128) {
          await Promise.all(files.slice(offset, offset + 128).map(async (file) => {
            try {
              await unlink(file);
            } catch {
              // Another workspace process may have pruned the same dead owner.
            }
          }));
          if (offset + 128 < files.length) {
            await new Promise<void>((resume) => setTimeout(resume, 8));
          }
        }
      }
    } catch {
      // Pruning is opportunistic; cache reads/builds remain the source of truth.
    }
  })().finally(() => {
    cleanedCacheDirectories.add(cacheDirectory);
    cacheCleanupInFlight.delete(cacheDirectory);
  });
  cacheCleanupInFlight.set(cacheDirectory, cleanup);
  return cleanup;
}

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

export interface DevelopmentModuleLoaderOptions {
  /** Where bundled candidates are written. Kept outside watched source trees by default. */
  readonly cacheRoot?: string;
}

export function resolveModuleCacheRoot(
  projectRoot = process.env.VIBEHARNESS_PROJECT_ROOT ?? process.cwd(),
): string {
  return resolve(projectRoot, "node_modules", ".vibeharness-cache");
}

export class DevelopmentModuleLoader {
  readonly #cacheRoot: string;

  constructor(options: DevelopmentModuleLoaderOptions = {}) {
    this.#cacheRoot = options.cacheRoot
      ?? (process.env.VIBEHARNESS_MODULE_CACHE_DIR?.trim() || undefined)
      ?? resolveModuleCacheRoot();
  }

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
    // Build output must live outside the watched tree: otherwise the watcher sees its own output
    // and cleanup races with the bundler.
    const bundleKey = createHash("sha1").update(bundleRoot).digest("hex").slice(0, 12);
    const cacheDirectory = resolve(this.#cacheRoot, bundleKey);
    await mkdir(cacheDirectory, { recursive: true });
    // Cache cleanup can traverse years of hot-reload outputs. Keep it off the
    // workspace startup critical path, while pruning only confirmed dead owners.
    void pruneAbandonedBundles(cacheDirectory);

    // Several desktop Agent servers may bundle the same sourceRoot concurrently during a
    // workspace switch. Content-hash-only filenames let Bun processes overwrite one another's
    // in-progress output, so give each build an owner-scoped filename.
    const buildId = `${process.pid}-${++loadSequence}-${processBuildNonce}`;
    const build = await Bun.build({
      entrypoints: [sourcePath],
      outdir: cacheDirectory,
      root: bundleRoot,
      naming: `${basename(sourcePath, ".ts")}-${buildId}-[hash].js`,
      target: "bun",
      format: "esm",
      packages: "external",
      metafile: true,
      sourcemap: "none",
      throw: true,
    });
    const output = build.outputs.find((entry) => entry.kind === "entry-point");
    if (!output) throw new Error(`Bun did not emit an entry point for '${sourcePath}'.`);

    const loaded: unknown = await import(pathToFileURL(resolve(output.path)).href + `?v=${buildId}`);
    if (!loaded || typeof loaded !== "object") throw new TypeError(`Module '${reference.modulePath}' did not export a plugin object.`);
    const moduleExports = loaded as Record<string, unknown>;
    const candidate = reference.exportName ? moduleExports[reference.exportName] : moduleExports.default ?? moduleExports.plugin;
    if (!candidate || typeof candidate !== "object") throw new TypeError(`Module '${reference.modulePath}' has no plugin export.`);
    const dependencies = new Set<string>([sourcePath, canonicalPath(sourcePath)]);
    const canonicalRoot = canonicalPath(bundleRoot);
    for (const inputPath of Object.keys(build.metafile?.inputs ?? {})) {
      const canonicalInput = canonicalPath(metafileInputPath(inputPath));
      dependencies.add(canonicalInput);
      // Watchers report paths in the caller's root, which may be a symlink or
      // junction. Preserve both identities for dependency matching.
      const withinRoot = relative(canonicalRoot, canonicalInput);
      if (!isAbsolute(withinRoot) && withinRoot !== ".." && !withinRoot.startsWith(".." + sep)) {
        dependencies.add(resolve(bundleRoot, withinRoot));
      }
    }
    return { plugin: candidate as PluginDefinition<unknown>, modulePath: sourcePath, dependencies };
  }
}
