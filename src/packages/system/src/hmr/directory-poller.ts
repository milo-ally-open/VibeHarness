import { lstatSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const ignoredDirectories = new Set([".git", "node_modules", "dist", "build", ".cache", ".vibeharness-cache"]);

/** Reconcile file notifications without following links or scanning generated trees. */
export function createDirectoryPoller(
  directory: string,
  onChange: (path: string) => void,
  options: { readonly intervalMs: number; readonly recursive: boolean; readonly filter?: (path: string) => boolean },
): { acknowledge(path: string): void; close(): void } {
  const root = resolve(directory);
  const fingerprint = (path: string): string | undefined => {
    try {
      const stat = lstatSync(path);
      return stat.isFile() ? `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}` : undefined;
    } catch {
      return undefined;
    }
  };
  const snapshot = (): Map<string, string> => {
    const files = new Map<string, string>();
    let visited = 0;
    const visit = (dir: string): void => {
      if (visited >= 10_000) return;
      try {
        for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (++visited > 10_000) break;
          const path = join(dir, entry.name);
          if (entry.isDirectory()) {
            if (options.recursive && !ignoredDirectories.has(basename(path))) visit(path);
          } else if (entry.isFile() && (!options.filter || options.filter(path))) {
            const value = fingerprint(path);
            if (value !== undefined) files.set(path, value);
          }
        }
      } catch {
        // A directory may be removed or become inaccessible during a scan.
      }
    };
    visit(root);
    return files;
  };
  let previous = snapshot();
  const timer = setInterval(() => {
    const current = snapshot();
    const changed = new Set<string>();
    for (const [path, value] of current) if (previous.get(path) !== value) changed.add(path);
    for (const path of previous.keys()) if (!current.has(path)) changed.add(path);
    previous = current;
    for (const path of changed) onChange(path);
  }, options.intervalMs);
  timer.unref?.();
  return {
    acknowledge(path) {
      const value = fingerprint(path);
      if (value === undefined) previous.delete(path);
      else if (!options.filter || options.filter(path)) previous.set(path, value);
    },
    close() { clearInterval(timer); },
  };
}
