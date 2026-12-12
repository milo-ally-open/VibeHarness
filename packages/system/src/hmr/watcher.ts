import { watch as watchFs } from "node:fs";
import { relative, resolve } from "node:path";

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
  const watcher = watchFs(absoluteDirectory, { recursive: options.recursive ?? true }, (_event, changedName) => {
    if (closed || changedName === null) return;
    const changedPath = resolve(absoluteDirectory, changedName.toString());
    if (options.filter && !options.filter(changedPath)) return;
    const existing = timers.get(changedPath);
    if (existing) clearTimeout(existing);
    timers.set(changedPath, setTimeout(() => {
      timers.delete(changedPath);
      if (!closed) void Promise.resolve(onChange(changedPath)).catch((error: unknown) => queueMicrotask(() => { throw error; }));
    }, delay));
  });
  watcher.on("error", (error) => {
    if (!closed) {
      if (options.onError) options.onError(error);
      else queueMicrotask(() => { throw error; });
    }
  });
  return {
    close: () => {
      if (closed) return;
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      watcher.close();
    },
  };
}

export function watchFile(filePath: string, onChange: () => void | Promise<void>, options: WatchOptions = {}): WatchHandle {
  const absolutePath = resolve(filePath);
  return watchDirectory(resolve(absolutePath, ".."), (changedPath) => {
    if (relative(absolutePath, changedPath) === "") return onChange();
  }, { ...options, recursive: false });
}
