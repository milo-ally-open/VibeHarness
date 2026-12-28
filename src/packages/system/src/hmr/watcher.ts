import { realpathSync, watch as watchFs, type FSWatcher } from "node:fs";
import { relative, resolve } from "node:path";
import { createDirectoryPoller } from "./directory-poller.js";

export interface WatchOptions {
  readonly debounceMs?: number;
  readonly recursive?: boolean;
  readonly filter?: (absolutePath: string) => boolean;
  readonly onError?: (error: Error) => void;
}

export interface WatchHandle {
  close(): void;
}

export function watchDirectory(directoryPath: string, onChange: (absolutePath: string) => void | Promise<void>, options: WatchOptions = {}): WatchHandle {
  const absoluteDirectory = resolve(directoryPath);
  const delay = options.debounceMs ?? 75;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  const recursive = options.recursive ?? true;
  const schedule = (changedPath: string): void => {
    if (closed) return;
    if (options.filter && !options.filter(changedPath)) return;
    const existing = timers.get(changedPath);
    if (existing) clearTimeout(existing);
    timers.set(changedPath, setTimeout(() => {
      timers.delete(changedPath);
      if (!closed) void Promise.resolve(onChange(changedPath)).catch((error: unknown) => queueMicrotask(() => { throw error; }));
    }, delay));
  };
  // macOS can lose FSEvents, particularly for newly created files and paths
  // under /var. Reconcile changes while keeping the caller's path identity.
  const poller = process.platform === "darwin" ? createDirectoryPoller(absoluteDirectory, schedule, {
    intervalMs: 1_000, recursive, ...(options.filter ? { filter: options.filter } : {}),
  }) : undefined;
  let watcher: FSWatcher | undefined;
  try {
    const nativeDirectory = process.platform === "darwin" ? realpathSync(absoluteDirectory) : absoluteDirectory;
    watcher = watchFs(nativeDirectory, { recursive }, (_event, changedName) => {
      if (closed || changedName === null) return;
      const changedPath = resolve(absoluteDirectory, changedName.toString());
      poller?.acknowledge(changedPath);
      schedule(changedPath);
    });
    watcher.on("error", (error) => {
      if (!closed) {
        if (options.onError) options.onError(error);
        else if (!poller) queueMicrotask(() => { throw error; });
      }
    });
  } catch (error) {
    if (!poller) throw error;
    if (error instanceof Error) options.onError?.(error);
  }
  return {
    close: () => {
      if (closed) return;
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      watcher?.close();
      poller?.close();
    },
  };
}

export function watchFile(filePath: string, onChange: () => void | Promise<void>, options: WatchOptions = {}): WatchHandle {
  const absolutePath = resolve(filePath);
  return watchDirectory(resolve(absolutePath, ".."), (changedPath) => {
    if (relative(absolutePath, changedPath) === "") return onChange();
  }, { ...options, recursive: false });
}
