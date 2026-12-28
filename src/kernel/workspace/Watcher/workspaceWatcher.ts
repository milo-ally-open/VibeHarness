import { watch, type FSWatcher } from "node:fs";
import { relative, resolve } from "node:path";
import { IGNORED_ENTRY_NAMES } from "../Files/files.js";
import type { WorkspaceFolderEntry } from "../Folders/workspaceFolders.js";
import { createPollingWatcher } from "./pollingWatcher.js";

const DEFAULT_DEBOUNCE_MS = 500;
const MAX_PATHS = 200;

export interface WorkspaceChange {
  readonly root: string;
  readonly paths: readonly string[];
  readonly git: boolean;
  readonly degraded: boolean;
}

export interface MultiFolderWorkspaceChange extends WorkspaceChange {
  readonly folderId: string;
  readonly alias: string;
  readonly prefixedPaths: readonly string[];
}

export interface WorkspaceWatcher {
  readonly root: string;
  close(): void;
}

export interface MultiFolderWorkspaceWatcher {
  folders(): readonly WorkspaceFolderEntry[];
  setFolders(folders: readonly WorkspaceFolderEntry[]): void;
  close(): void;
}

function classifyPath(path: string): { ignored: boolean; git: boolean } {
  let start = 0;
  let hasSegment = false;
  while (start < path.length) {
    while (start < path.length && (path[start] === "/" || path[start] === "\\")) start += 1;
    if (start >= path.length) break;
    let end = start;
    while (end < path.length && path[end] !== "/" && path[end] !== "\\") end += 1;
    const segment = path.slice(start, end);
    if (!hasSegment && segment === ".git") return { ignored: true, git: true };
    hasSegment = true;
    if (IGNORED_ENTRY_NAMES.has(segment)) return { ignored: true, git: false };
    start = end + 1;
  }
  return hasSegment ? { ignored: false, git: false } : { ignored: true, git: false };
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

  // FSEvents can miss changes made immediately after a directory is created.
  // Keep native notifications and reconcile bounded snapshots on macOS.
  const polling = process.platform === "darwin" ? createPollingWatcher({
    roots: () => [...["HEAD", "index", "packed-refs", "refs"].map((name) =>
      resolve(root, ".git", name)), root],
    ignoredNames: IGNORED_ENTRY_NAMES,
    intervalMs: 3_000,
    onChange: (paths) => {
      for (const path of paths) onEvent("change", relative(root, path));
    },
  }) : undefined;

  return {
    root,
    close() {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      watcher?.close();
      watcher = undefined;
      polling?.close();
      pendingPaths.clear();
      pendingGit = false;
    },
  };
}

export function createMultiFolderWorkspaceWatcher(options: {
  readonly folders: readonly WorkspaceFolderEntry[];
  readonly onChange: (change: MultiFolderWorkspaceChange) => void;
  readonly debounceMs?: number;
}): MultiFolderWorkspaceWatcher {
  let closed = false;
  let currentFolders: WorkspaceFolderEntry[] = [...options.folders];
  const watchers = new Map<string, { folder: WorkspaceFolderEntry; watcher: WorkspaceWatcher }>();

  const syncWatchers = (folders: readonly WorkspaceFolderEntry[]): void => {
    currentFolders = [...folders];
    if (closed) return;
    const nextByRoot = new Map<string, WorkspaceFolderEntry>();
    for (const folder of folders) {
      const rootKey = process.platform === "win32"
        ? resolve(folder.path).toLowerCase()
        : resolve(folder.path);
      if (!nextByRoot.has(rootKey)) nextByRoot.set(rootKey, folder);
    }

    for (const [rootKey, entry] of watchers) {
      if (!nextByRoot.has(rootKey)) {
        entry.watcher.close();
        watchers.delete(rootKey);
      } else {
        entry.folder = nextByRoot.get(rootKey)!;
      }
    }

    for (const [rootKey, folder] of nextByRoot) {
      if (watchers.has(rootKey)) continue;
      const watcher = createWorkspaceWatcher({
        root: folder.path,
        ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
        onChange: (change) => {
          const active = watchers.get(rootKey)?.folder ?? folder;
          options.onChange({
            ...change,
            folderId: active.id,
            alias: active.alias,
            prefixedPaths: change.paths.map((item) => `${active.alias}/${item}`),
          });
        },
      });
      watchers.set(rootKey, { folder, watcher });
    }
  };

  syncWatchers(options.folders);

  return {
    folders() {
      return currentFolders;
    },
    setFolders(folders) {
      syncWatchers(folders);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const entry of watchers.values()) entry.watcher.close();
      watchers.clear();
    },
  };
}
