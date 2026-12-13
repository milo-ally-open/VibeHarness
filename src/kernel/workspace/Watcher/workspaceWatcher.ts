import { watch, type FSWatcher } from "node:fs";
import { resolve } from "node:path";
import { IGNORED_ENTRY_NAMES } from "../Files/files.js";

const DEFAULT_DEBOUNCE_MS = 400;
const MAX_PATHS = 200;

export interface WorkspaceChange {
  readonly root: string;
  readonly paths: readonly string[];
  readonly git: boolean;
  readonly degraded: boolean;
}

export interface WorkspaceWatcher {
  readonly root: string;
  close(): void;
}

function classifyPath(path: string): { ignored: boolean; git: boolean } {
  const segments = path.split(/[\\/]/).filter(Boolean);
  if (!segments.length) return { ignored: true, git: false };
  if (segments[0] === ".git") return { ignored: true, git: true };
  return {
    ignored: segments.some((segment) => IGNORED_ENTRY_NAMES.has(segment)),
    git: false,
  };
}

export function createWorkspaceWatcher(options: {
  readonly root: string;
  readonly onChange: (change: WorkspaceChange) => void;
  readonly debounceMs?: number;
}): WorkspaceWatcher {
  const root = resolve(options.root);
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const pendingPaths = new Set<string>();
  let pendingGit = false;
  let degraded = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: FSWatcher | undefined;

  const flush = (): void => {
    timer = undefined;
    if (closed || (!pendingPaths.size && !pendingGit)) return;
    const change: WorkspaceChange = {
      root,
      paths: [...pendingPaths].slice(0, MAX_PATHS),
      git: pendingGit,
      degraded,
    };
    pendingPaths.clear();
    pendingGit = false;
    options.onChange(change);
  };

  const schedule = (): void => {
    if (timer) return;
    timer = setTimeout(flush, debounceMs);
    timer.unref?.();
  };

  const onEvent = (_event: string, filename: string | Buffer | null): void => {
    if (closed) return;
    if (filename === null) {
      pendingGit = true;
      schedule();
      return;
    }

    const relativePath = String(filename).replace(/\\/g, "/");
    const classification = classifyPath(relativePath);
    if (classification.git) {
      pendingGit = true;
      schedule();
      return;
    }
    if (classification.ignored) return;
    if (pendingPaths.size < MAX_PATHS) pendingPaths.add(relativePath);
    schedule();
  };

  const startWatcher = (recursive: boolean): void => {
    const current = watch(root, { recursive }, onEvent);
    watcher = current;
    current.on("error", () => {
      current.close();
      if (watcher === current) watcher = undefined;
      degraded = true;
      if (!recursive || closed) return;
      try {
        startWatcher(false);
      } catch {
        watcher = undefined;
      }
    });
  };

  try {
    startWatcher(true);
  } catch {
    degraded = true;
    try {
      startWatcher(false);
    } catch {
      watcher = undefined;
    }
  }

  return {
    root,
    close() {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      watcher?.close();
      watcher = undefined;
      pendingPaths.clear();
      pendingGit = false;
    },
  };
}
