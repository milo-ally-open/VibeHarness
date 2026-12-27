import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Resolve the base global configuration directory for VibeHarness. */
export function resolveGlobalConfigBase(): string {
  const configured = process.env.VIBEHARNESS_CONFIG_DIR?.trim()
    || process.env.XDG_CONFIG_HOME?.trim()
    || process.env.LOCALAPPDATA?.trim()
    || (process.env.VIBEHARNESS_HOME?.trim()
      ? join(process.env.VIBEHARNESS_HOME.trim(), "data")
      : undefined)
    || join(homedir(), ".config");
  return resolve(configured);
}

/** Resolve the global VibeHarness configuration root (`<configBase>/VibeHarness`). */
export function resolveGlobalAppConfigRoot(): string {
  return join(resolveGlobalConfigBase(), "VibeHarness");
}

/** Resolve the global VibeHarness cache root. */
export function resolveGlobalAppCacheRoot(): string {
  const home = process.env.VIBEHARNESS_HOME?.trim();
  if (home) return join(resolve(home), "cache");
  const cacheBase = process.env.XDG_CACHE_HOME?.trim();
  if (cacheBase) return join(resolve(cacheBase), "VibeHarness");
  const configDir = process.env.VIBEHARNESS_CONFIG_DIR?.trim();
  if (configDir) return join(resolve(configDir), "VibeHarness", "cache");
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (localAppData) return join(resolve(localAppData), "VibeHarness", "cache");
  return join(homedir(), ".cache", "VibeHarness");
}

/** Resolve the global VibeHarness runtime temporary root. */
export function resolveGlobalAppTempRoot(): string {
  const configured = process.env.VIBEHARNESS_RUNTIME_TEMP_DIR?.trim();
  if (configured) return resolve(configured);
  const home = process.env.VIBEHARNESS_HOME?.trim();
  if (home) return join(resolve(home), "tmp");
  const configDir = process.env.VIBEHARNESS_CONFIG_DIR?.trim();
  if (configDir) return join(resolve(configDir), "VibeHarness", "tmp");
  return join(tmpdir(), "vibeharness");
}

/** Stable SHA-256 key identifying a workspace path without storing inside it. */
export function workspaceStorageKey(workspaceRoot: string): string {
  const resolved = resolve(workspaceRoot);
  const identity = process.platform === "win32" ? resolved.toLocaleLowerCase() : resolved;
  return createHash("sha256").update(identity).digest("hex");
}

export function isWithinDirectory(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export function isMissingFileError(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && (error as NodeJS.ErrnoException).code === "ENOENT";
}

export function isReadOnlyOrPermissionError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const code = String((error as NodeJS.ErrnoException).code);
  return code === "EPERM" || code === "EACCES" || code === "EROFS";
}

/**
 * Safely resolve (and optionally create) a nested directory under `baseRoot`,
 * refusing symlinks and path escapes at every created/traversed segment.
 */
export async function resolveOwnedDirectorySegments(
  baseRoot: string,
  segments: readonly string[],
  create: boolean,
  label: string,
): Promise<string | null> {
  const resolvedBase = resolve(baseRoot);
  if (create) {
    await mkdir(resolvedBase, { recursive: true });
  } else {
    const baseInfo = await lstat(resolvedBase).catch((error: unknown) => {
      if (isMissingFileError(error)) return undefined;
      throw error;
    });
    if (!baseInfo) return null;
  }

  let current = await realpath(resolvedBase);
  const root = current;
  for (const segment of segments) {
    const target = join(current, segment);
    let info = await lstat(target).catch((error: unknown) => {
      if (isMissingFileError(error)) return undefined;
      throw error;
    });
    if (!info && !create) return null;
    if (info?.isSymbolicLink()) {
      throw new TypeError(`${label} directories cannot be symbolic links.`);
    }
    if (!info) {
      await mkdir(target).catch((error: unknown) => {
        if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")) {
          throw error;
        }
      });
      info = await lstat(target);
    }
    if (info.isSymbolicLink()) {
      throw new TypeError(`${label} directories cannot be symbolic links.`);
    }
    if (!info.isDirectory()) {
      throw new TypeError(`${label} path is not a directory.`);
    }
    const actual = await realpath(target);
    if (!isWithinDirectory(root, actual)) {
      throw new TypeError(`${label} directory escapes its storage root.`);
    }
    current = actual;
  }
  return current;
}
