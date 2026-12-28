import { lstatSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

/** A bounded fallback for platforms where native file notifications can be lost. */
export function createPollingWatcher(options: {
  readonly roots: () => readonly string[];
  readonly ignoredNames: ReadonlySet<string>;
  readonly onChange: (paths: readonly string[]) => void;
  readonly intervalMs?: number;
  readonly maxEntries?: number;
}): { close(): void } {
  const snapshot = (): Map<string, string> => {
    const entries = new Map<string, string>();
    const limit = options.maxEntries ?? 4_000;
    const visit = (path: string, explicit: boolean): void => {
      if (entries.size >= limit || entries.has(path)) return;
      if (!explicit && options.ignoredNames.has(basename(path))) return;
      try {
        const linkInfo = lstatSync(path);
        // An explicitly selected root may be an alias. Never follow child links.
        const info = explicit && linkInfo.isSymbolicLink() ? statSync(path) : linkInfo;
        if (info.isDirectory()) {
          // Directory contents are tracked separately. Avoid reacting to ignored children.
          entries.set(path, "directory");
          for (const name of readdirSync(path).sort()) {
            if (entries.size >= limit) break;
            visit(join(path, name), false);
          }
        } else {
          // Never follow symbolic links during a scan.
          entries.set(path, `${info.mode}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`);
        }
      } catch {
        // Missing or inaccessible paths may appear on a later scan.
      }
    };
    for (const root of options.roots()) visit(resolve(root), true);
    return entries;
  };

  let previous = snapshot();
  const timer = setInterval(() => {
    const current = snapshot();
    const changed: string[] = [];
    for (const [path, value] of current) {
      if (previous.get(path) !== value) changed.push(path);
    }
    for (const path of previous.keys()) {
      if (!current.has(path)) changed.push(path);
    }
    previous = current;
    if (changed.length) options.onChange(changed.slice(0, 200));
  }, options.intervalMs ?? 1_000);
  timer.unref?.();
  return { close: () => clearInterval(timer) };
}
