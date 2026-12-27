import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

const MAX_PRIVATE_TEMP_AGE_MS = 24 * 60 * 60 * 1_000;
const PRIVATE_TEMP_NAME = /^mb-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Remove only old, direct-child per-run directories; never follow links or touch other names. */
export async function cleanupOldSandboxTempDirs(
  root: string,
  now = Date.now(),
): Promise<number> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return 0;
    throw error;
  }

  let removed = 0;
  for (const entry of entries) {
    if (!PRIVATE_TEMP_NAME.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
    const target = join(root, entry.name);
    try {
      const info = await lstat(target);
      if (!info.isDirectory() || info.isSymbolicLink() || now - info.mtimeMs <= MAX_PRIVATE_TEMP_AGE_MS) continue;
      await rm(target, { recursive: true, force: true });
      removed += 1;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") continue;
      // A locked/replaced temp directory is preserved and retried on a later run.
    }
  }
  return removed;
}

const cleanupByRoot = new Map<string, Promise<void>>();

/** Startup cleanup runs once per root, before this process launches its first runner. */
export function cleanupOldSandboxTempDirsOnce(root: string): Promise<void> {
  const existing = cleanupByRoot.get(root);
  if (existing) return existing;
  const cleanup = cleanupOldSandboxTempDirs(root).then(() => undefined).catch(() => undefined);
  cleanupByRoot.set(root, cleanup);
  return cleanup;
}
