import { requestConfirmation } from "../Dialogs/confirmation.js";
import { Component, lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import {
  LuChevronDown,
  LuChevronRight,
  LuFileDiff,
  LuFolder,
  LuFolderOpen,
  LuRefreshCw,
  LuSave,
  LuX,
} from "react-icons/lu";
import type { WorkspaceEntry } from "@vibeharness/agent";
import { formatNumber, translate } from "../I18n/i18n.js";
import {
  clampWorkspaceTreeWidth,
  readWorkspaceFileViewPosition,
  readWorkspacePanelState,
  writeWorkspaceFileViewPosition,
  writeWorkspacePanelState,
  workspacePanelScope,
} from "../Renderer/uiStateStorage.js";
import {
  buildWorkspaceTabLabels,
  decodeFolderTreeKey,
  encodeFolderTreeKey,
  workspaceEntriesForRender,
  workspaceMultiDirectoriesToRefresh,
  type WorkspaceTreeFolder,
} from "./workspaceTree.js";
import {
  aggregateChangedCheckpointFiles,
  buildChangedFileTree,
  type AggregatedChangedFile,
  type ChangedFileTreeNode,
  type CheckpointEntry,
} from "../Chat/checkpointDiff.js";
import { WorkspaceFileIcon } from "./workspaceFileIcon.js";
import { WorkspaceImagePreview } from "./workspaceImagePreview.js";
import { convertedWorkspaceBinaryPath, isBinaryWorkspaceKind, workspaceFileKind } from "./workspaceFileKind.js";
import "./workspacePanel.css";

function createWorkspaceEditors() {
  const WorkspaceMonacoEditor = lazy(async () => {
    const module = await import("./workspaceMonacoEditor.js");
    return { default: module.WorkspaceMonacoEditor };
  });
  const WorkspaceMonacoDiffEditor = lazy(async () => {
    const module = await import("./workspaceMonacoDiffEditor.js");
    return { default: module.WorkspaceMonacoDiffEditor };
  });
  const SpreadsheetEditor = lazy(async () => {
    const module = await import("./workspaceSpreadsheetEditor.js");
    return { default: module.WorkspaceSpreadsheetEditor };
  });
  const WordEditor = lazy(async () => {
    const module = await import("./workspaceWordEditor.js");
    return { default: module.WorkspaceWordEditor };
  });
  const SlidesEditor = lazy(async () => {
    const module = await import("./workspaceSlidesEditor.js");
    return { default: module.WorkspaceSlidesEditor };
  });
  const LegacyWordEditor = lazy(async () => {
    const module = await import("./workspaceLegacyWordEditor.js");
    return { default: module.WorkspaceLegacyWordEditor };
  });
  const ExtendedOfficeEditor = lazy(async () => {
    const module = await import("./workspaceExtendedOfficeEditor.js");
    return { default: module.WorkspaceExtendedOfficeEditor };
  });
  const WorkspaceMarkdown = lazy(async () => {
    const module = await import("./workspaceMarkdownEditor.js");
    return { default: module.WorkspaceMarkdownEditor };
  });
  return { WorkspaceMonacoEditor, WorkspaceMonacoDiffEditor, SpreadsheetEditor, WordEditor, SlidesEditor, LegacyWordEditor, ExtendedOfficeEditor, WorkspaceMarkdown };
}

type WorkspaceEditorBoundaryProps = {
  readonly children: ReactNode;
  readonly onRetry: () => void;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSave: () => void;
};

type WorkspaceEditorBoundaryState = { readonly error: Error | null };

class WorkspaceEditorBoundary extends Component<WorkspaceEditorBoundaryProps, WorkspaceEditorBoundaryState> {
  state: WorkspaceEditorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): WorkspaceEditorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    console.error("Workspace text editor failed to render", error);
  }

  render() {
    if (this.state.error) {
      return <div className="workspace-editor__crash-fallback">
        <div className="workspace-editor__crash-message" role="alert">
          <strong>{translate("workspace.editorFailed")}</strong>
          <span>{this.state.error.message || translate("workspace.unknown")}</span>
          <button type="button" onClick={this.props.onRetry}>{translate("workspace.retryEditor")}</button>
        </div>
        <textarea
          aria-label={translate("workspace.fileFallback")}
          spellCheck={false}
          value={this.props.value}
          onChange={(event) => this.props.onChange(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              this.props.onSave();
            }
          }}
        />
      </div>;
    }
    return this.props.children;
  }
}

class WorkspaceFileEditorBoundary extends Component<{
  readonly children: ReactNode;
  readonly onRetry: () => void;
}, WorkspaceEditorBoundaryState> {
  state: WorkspaceEditorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): WorkspaceEditorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("Workspace document editor failed to render", error);
  }

  render() {
    if (this.state.error) return <div className="workspace-editor__document-error" role="alert">
      <strong>{translate("workspace.documentFailed")}</strong>
      <span>{this.state.error.message || translate("workspace.documentHelp")}</span>
      <button type="button" onClick={this.props.onRetry}>{translate("workspace.retry")}</button>
    </div>;
    return this.props.children;
  }
}

type WorkspaceFile = {
  readonly path: string;
  readonly content: string;
  readonly size: number;
};

type WorkspaceEditorTab = WorkspaceFile & {
  readonly binaryContent?: Uint8Array;
  readonly binaryRevision?: string;
  readonly mime?: string;
  readonly savedContent: string;
  readonly status: "saved" | "editing" | "dirty" | "saving" | "error";
  readonly revision: number;
  readonly error?: string;
};

type WorkspaceRawFile = {
  readonly path: string;
  readonly contentBase64: string;
  readonly mime: string;
  readonly revision: string;
  readonly size: number;
};

function fromBase64(value: string): Uint8Array {
  const decoded = atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

function bytesToBlobUrl(bytes: Uint8Array, mime: string): string {
  return URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer as ArrayBuffer], { type: mime }));
}

function WorkspaceBinaryPreview({ bytes, path, mime }: { readonly bytes: Uint8Array; readonly path: string; readonly mime: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const next = bytesToBlobUrl(bytes, mime);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [bytes, mime]);
  if (!url) return null;
  const kind = workspaceFileKind(path);
  if (kind === "image") return <WorkspaceImagePreview key={url} url={url} path={path} />;
  if (kind === "video") return <div className="workspace-media"><video src={url} controls /></div>;
  if (kind === "audio") return <div className="workspace-media"><audio src={url} controls /></div>;
  return null;
}

type WorkspaceChange = {
  readonly paths: readonly string[];
  readonly prefixedPaths?: readonly string[];
  readonly folderIds?: readonly string[];
};

async function request<T>(path: string, workspacePath: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (workspacePath.trim()) headers.set("x-vibeharness-workspace", workspacePath);
  const response = await fetch(path, { ...init, headers });
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value;
}

const DIR_RENDER_STEP = 250;
const PANEL_STATE_PERSIST_DEBOUNCE_MS = 280;
const FOCUS_TREE_REFRESH_COOLDOWN_MS = 3_000;
const CHANGE_EVENT_COALESCE_MS = 200;

export const WorkspacePanel = memo(function WorkspacePanel({
  workspacePath,
  sessionId,
  folders: propFolders,
  visible = true,
  checkpoints,
  requestedDiff,
}: {
  readonly workspacePath: string;
  readonly sessionId?: string;
  readonly folders?: readonly WorkspaceTreeFolder[];
  readonly visible?: boolean;
  readonly checkpoints?: readonly CheckpointEntry[];
  readonly requestedDiff?: { readonly checkpointId: string; readonly path: string; readonly nonce: number } | null;
}) {
  const panelScope = workspacePanelScope(workspacePath, sessionId);
  const [fetchedFolders, setFetchedFolders] = useState<readonly WorkspaceTreeFolder[]>([]);
  const activeFolders = propFolders && propFolders.length > 0 ? propFolders : fetchedFolders;
  const isMultiFolder = activeFolders.length > 1;
  const activeFoldersRef = useRef(activeFolders);
  activeFoldersRef.current = activeFolders;
  const foldersSignature = activeFolders.map((item) => `${item.id}:${item.alias}`).join("|");
  const [entriesByDirectory, setEntriesByDirectory] = useState<Record<string, readonly WorkspaceEntry[]>>({});
  const entriesByDirectoryRef = useRef(entriesByDirectory);
  entriesByDirectoryRef.current = entriesByDirectory;
  const [expandedDirectories, setExpandedDirectories] = useState<ReadonlySet<string>>(new Set());
  const expandedDirectoriesRef = useRef(expandedDirectories);
  expandedDirectoriesRef.current = expandedDirectories;
  const [directoryRenderLimits, setDirectoryRenderLimits] = useState<Record<string, number>>({});
  const [loadingDirectories, setLoadingDirectories] = useState<ReadonlySet<string>>(new Set());
  const [directoryErrors, setDirectoryErrors] = useState<Record<string, string>>({});
  const [tabs, setTabs] = useState<readonly WorkspaceEditorTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [editorError, setEditorError] = useState("");
  const [editorRetry, setEditorRetry] = useState(0);
  // React.lazy caches rejected promises. Recreate the loaders on an explicit retry.
  const { WorkspaceMonacoEditor, WorkspaceMonacoDiffEditor, SpreadsheetEditor, WordEditor, SlidesEditor,
    LegacyWordEditor, ExtendedOfficeEditor, WorkspaceMarkdown } = useMemo(createWorkspaceEditors, [editorRetry]);
  const [treeFilter, setTreeFilter] = useState("");
  const [changedSectionExpanded, setChangedSectionExpanded] = useState(true);
  const [allSectionExpanded, setAllSectionExpanded] = useState(true);
  const [collapsedChangedDirs, setCollapsedChangedDirs] = useState<ReadonlySet<string>>(() => new Set());
  const [activeDiff, setActiveDiff] = useState<{
    readonly checkpointId: string;
    readonly path: string;
    readonly status: "loading" | "ready" | "error";
    readonly before: string;
    readonly after: string;
    readonly skippedReason?: string;
    readonly error?: string;
    readonly added?: number;
    readonly removed?: number;
  } | null>(null);
  const diffCacheRef = useRef(new Map<string, { before: string; after: string; skippedReason?: string }>());
  const diffAbortRef = useRef<AbortController | null>(null);
  const changedFiles = useMemo(
    () => aggregateChangedCheckpointFiles(checkpoints ?? []),
    [checkpoints],
  );
  const filteredChangedFiles = useMemo(() => {
    const needle = treeFilter.trim().toLowerCase();
    if (!needle) return changedFiles;
    return changedFiles.filter((file) => file.path.toLowerCase().includes(needle));
  }, [changedFiles, treeFilter]);
  const changedTree = useMemo(
    () => buildChangedFileTree(filteredChangedFiles),
    [filteredChangedFiles],
  );

  function openChangedFileDiff(file: AggregatedChangedFile) {
    if (!sessionId) return;
    const cacheKey = `${sessionId}::${file.checkpointId}::${file.path}`;
    const cached = diffCacheRef.current.get(cacheKey);
    if (cached) {
      diffCacheRef.current.delete(cacheKey);
      diffCacheRef.current.set(cacheKey, cached);
      setActiveDiff({
        checkpointId: file.checkpointId,
        path: file.path,
        status: "ready",
        before: cached.before,
        after: cached.after,
        ...(cached.skippedReason ? { skippedReason: cached.skippedReason } : {}),
        ...(file.added !== undefined ? { added: file.added } : {}),
        ...(file.removed !== undefined ? { removed: file.removed } : {}),
      });
      return;
    }
    diffAbortRef.current?.abort();
    const controller = new AbortController();
    diffAbortRef.current = controller;
    setActiveDiff({
      checkpointId: file.checkpointId,
      path: file.path,
      status: "loading",
      before: "",
      after: "",
      ...(file.added !== undefined ? { added: file.added } : {}),
      ...(file.removed !== undefined ? { removed: file.removed } : {}),
    });
    const url = `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/${encodeURIComponent(file.checkpointId)}/diff?path=${encodeURIComponent(file.path)}`;
    void request<{ diff: { before: string; after: string; skippedReason?: string } }>(
      url,
      workspacePath,
      { signal: controller.signal },
    ).then((payload) => {
      if (controller.signal.aborted) return;
      const entry = {
        before: payload.diff.before,
        after: payload.diff.after,
        ...(payload.diff.skippedReason ? { skippedReason: payload.diff.skippedReason } : {}),
      };
      if (diffCacheRef.current.size >= 24) {
        const oldest = diffCacheRef.current.keys().next().value;
        if (oldest !== undefined) diffCacheRef.current.delete(oldest);
      }
      diffCacheRef.current.set(cacheKey, entry);
      setActiveDiff({
        checkpointId: file.checkpointId,
        path: file.path,
        status: "ready",
        before: entry.before,
        after: entry.after,
        ...(entry.skippedReason ? { skippedReason: entry.skippedReason } : {}),
        ...(file.added !== undefined ? { added: file.added } : {}),
        ...(file.removed !== undefined ? { removed: file.removed } : {}),
      });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setActiveDiff({
        checkpointId: file.checkpointId,
        path: file.path,
        status: "error",
        before: "",
        after: "",
        error: error instanceof Error ? error.message : String(error),
        ...(file.added !== undefined ? { added: file.added } : {}),
        ...(file.removed !== undefined ? { removed: file.removed } : {}),
      });
    });
  }

  useEffect(() => () => diffAbortRef.current?.abort(), []);
  useEffect(() => {
    setActiveDiff(null);
    diffCacheRef.current.clear();
  }, [sessionId, workspacePath]);
  useEffect(() => {
    if (!requestedDiff || !sessionId) return;
    setChangedSectionExpanded(true);
    const matched = changedFiles.find((item) => item.path === requestedDiff.path);
    openChangedFileDiff({
      checkpointId: requestedDiff.checkpointId,
      path: requestedDiff.path,
      ...(matched?.added !== undefined ? { added: matched.added } : {}),
      ...(matched?.removed !== undefined ? { removed: matched.removed } : {}),
    });
  }, [requestedDiff?.nonce]);
  useEffect(() => {
    if (!activeDiff || !sessionId) return;
    const latest = changedFiles.find((item) => item.path === activeDiff.path);
    if (!latest) return;
    if (latest.checkpointId !== activeDiff.checkpointId
      || latest.added !== activeDiff.added
      || latest.removed !== activeDiff.removed) {
      diffCacheRef.current.delete(`${sessionId}::${latest.checkpointId}::${latest.path}`);
      openChangedFileDiff(latest);
    }
  }, [changedFiles]);
  const [treeWidth, setTreeWidth] = useState(190);
  const treeResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const editorSurfaceRef = useRef<HTMLDivElement>(null);
  const tabsScrollerRef = useRef<HTMLDivElement>(null);
  const tabElementsRef = useRef(new Map<string, HTMLDivElement>());
  const scrollSaveTimersRef = useRef(new Map<string, number>());
  const panelPersistTimerRef = useRef<number | null>(null);
  const pendingChangedDirsRef = useRef(new Set<string>());
  const changeFlushTimerRef = useRef<number | null>(null);
  const staleTreeWhileHiddenRef = useRef(false);
  const lastFocusRefreshAtRef = useRef(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const tabsRef = useRef<readonly WorkspaceEditorTab[]>(tabs);
  const activePathRef = useRef<string | null>(activePath);
  const workspacePathRef = useRef(workspacePath);
  workspacePathRef.current = workspacePath;
  const locallySavedPathsRef = useRef(new Map<string, number>());
  const discardedBinaryRevisionsRef = useRef(new Map<string, string>());
  const saveTimersRef = useRef(new Map<string, number>());
  const savesInFlightRef = useRef(new Map<string, Promise<boolean>>());
  const openingPathsRef = useRef(new Set<string>());
  const directoryRequestIdsRef = useRef(new Map<string, number>());
  const restoringWorkspaceRef = useRef<string | null>(null);

  useEffect(() => { tabsRef.current = tabs; }, [tabs]);
  useEffect(() => { activePathRef.current = activePath; }, [activePath]);

  function updateTab(path: string, update: (current: WorkspaceEditorTab) => WorkspaceEditorTab) {
    setTabs((current) => {
      const next = current.map((tab) => tab.path === path ? update(tab) : tab);
      tabsRef.current = next;
      return next;
    });
  }

  function setBinaryEditorPending(path: string, pending: boolean) {
    // A remounted editor can legitimately start editing the same on-disk
    // revision after the user discarded an earlier editor instance. Keep the
    // discard marker until that new edit is explicit; delayed callbacks from
    // the discarded instance must remain ignored.
    if (pending) discardedBinaryRevisionsRef.current.delete(path);
    updateTab(path, (current) => {
      if (pending && (current.status === "saved" || current.status === "error")) return { ...current, status: "editing", error: undefined };
      if (!pending && current.status === "editing") return { ...current, status: "saved" };
      return current;
    });
  }

  async function loadDirectory(path: string) {
    const requestId = (directoryRequestIdsRef.current.get(path) ?? 0) + 1;
    directoryRequestIdsRef.current.set(path, requestId);
    setLoadingDirectories((current) => new Set(current).add(path));
    setDirectoryErrors((current) => {
      const next = { ...current };
      delete next[path];
      return next;
    });
    const folders = activeFoldersRef.current;
    const multi = folders.length > 1;
    const decoded = decodeFolderTreeKey(path, folders);
    const folderQuery = decoded.folder ? `folder=${encodeURIComponent(decoded.folder.id)}&` : "";
    try {
      const result = await request<{ entries: WorkspaceEntry[] }>(
        `/api/workspace/files?${folderQuery}path=${encodeURIComponent(decoded.relPath)}`,
        workspacePath,
      );
      if (directoryRequestIdsRef.current.get(path) === requestId) {
        const remapped = multi && decoded.folder
          ? result.entries.map((entry) => ({
              ...entry,
              path: encodeFolderTreeKey(decoded.folder!.id, entry.path, true),
            }))
          : result.entries;
        setEntriesByDirectory((current) => ({ ...current, [path]: remapped }));
      }
    } catch (cause) {
      if (directoryRequestIdsRef.current.get(path) === requestId) {
        setDirectoryErrors((current) => ({
          ...current,
          [path]: cause instanceof Error ? cause.message : String(cause),
        }));
      }
    } finally {
      if (directoryRequestIdsRef.current.get(path) === requestId) {
        setLoadingDirectories((current) => {
          const next = new Set(current);
          next.delete(path);
          return next;
        });
      }
    }
  }

  function refreshWorkspaceTree() {
    for (const path of workspaceMultiDirectoriesToRefresh(expandedDirectoriesRef.current, activeFoldersRef.current)) {
      void loadDirectory(path);
    }
  }

  async function saveFile(path: string): Promise<boolean> {
    const savingWorkspace = workspacePath;
    const existing = savesInFlightRef.current.get(path);
    if (existing && !await existing) return false;
    const tab = tabsRef.current.find((item) => item.path === path);
    if (!tab) return true;
    if (tab.status !== "dirty") return tab.status !== "error";

    const snapshot = tab;
    const folders = activeFoldersRef.current;
    const multi = folders.length > 1;
    const decoded = decodeFolderTreeKey(path, folders);
    const folderId = decoded.folder?.id;
    const relPath = decoded.relPath;
    updateTab(path, (current) => current.revision === snapshot.revision
      ? { ...current, status: "saving", error: undefined }
      : current);
    const binaryKind = isBinaryWorkspaceKind(workspaceFileKind(relPath));
    const convertedRel = convertedWorkspaceBinaryPath(relPath);
    const convertedBinary = convertedRel !== null;
    const binarySavePath = convertedRel ?? relPath;
    const save = (binaryKind ? request<{ path: string; revision: string; size: number }>(`/api/workspace/raw`, workspacePath, {
      method: convertedBinary ? "POST" : "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(folderId ? { folder: folderId } : {}),
        path: binarySavePath,
        contentBase64: toBase64(snapshot.binaryContent ?? new Uint8Array()),
        ...(convertedBinary ? {} : { expectedRevision: snapshot.binaryRevision }),
      }),
    }).then((saved) => {
      if (workspacePathRef.current !== savingWorkspace) return true;
      const savedKey = folderId ? encodeFolderTreeKey(folderId, saved.path, multi) : saved.path;
      updateTab(path, (current) => ({
        ...current,
        path: savedKey,
        savedContent: current.content,
        binaryRevision: saved.revision,
        size: saved.size,
        status: current.revision === snapshot.revision ? "saved" : "dirty",
        error: undefined,
      }));
      if (convertedBinary) {
        activePathRef.current = savedKey;
        setActivePath(savedKey);
      }
      locallySavedPathsRef.current.set(savedKey, Date.now());
      window.dispatchEvent(new CustomEvent("vibe-workspace-changed", { detail: { paths: [savedKey, saved.path] } }));
      return true;
    }) : request<WorkspaceFile>(`/api/workspace/file`, workspacePath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(folderId ? { folder: folderId } : {}),
        path: relPath,
        content: snapshot.content,
        expectedContent: snapshot.savedContent,
      }),
    }).then((saved) => {
      if (workspacePathRef.current !== savingWorkspace) return true;
      updateTab(path, (current) => ({
        ...current,
        savedContent: saved.content,
        size: saved.size,
        status: current.revision === snapshot.revision ? "saved" : "dirty",
        error: undefined,
      }));
      locallySavedPathsRef.current.set(path, Date.now());
      window.dispatchEvent(new CustomEvent("vibe-workspace-changed", { detail: { paths: [path, relPath] } }));
      return true;
    })).catch((cause: unknown) => {
      if (workspacePathRef.current !== savingWorkspace) return true;
      const message = cause instanceof Error ? cause.message : String(cause);
      updateTab(path, (current) => ({ ...current, status: "error", error: message }));
      return false;
    }).finally(() => {
      savesInFlightRef.current.delete(path);
    });
    savesInFlightRef.current.set(path, save);
    return save;
  }

  async function openFile(
    rawPath: string,
    options?: { readonly silentIfMissing?: boolean; readonly activate?: boolean },
  ): Promise<boolean> {
    const folders = activeFoldersRef.current;
    const multi = folders.length > 1;
    const decoded = decodeFolderTreeKey(rawPath, folders);
    const folderId = decoded.folder?.id;
    const relPath = decoded.relPath;
    const path = folderId && multi ? encodeFolderTreeKey(folderId, relPath, true) : relPath;
    const folderQuery = folderId ? `folder=${encodeURIComponent(folderId)}&` : "";
    const shouldActivate = options?.activate !== false;
    const existing = tabsRef.current.find((tab) => tab.path === path);
    if (existing) {
      if (shouldActivate) setActivePath(path);
      return true;
    }
    if (openingPathsRef.current.has(path)) return false;
    openingPathsRef.current.add(path);
    const openingWorkspace = workspacePath;
    if (!options?.silentIfMissing) setEditorError("");
    try {
      const kind = workspaceFileKind(relPath);
      if (isBinaryWorkspaceKind(kind)) {
        const raw = await request<WorkspaceRawFile>(
          `/api/workspace/raw?${folderQuery}path=${encodeURIComponent(relPath)}`,
          workspacePath,
        );
        if (workspacePathRef.current !== openingWorkspace) return false;
        const bytes = fromBase64(raw.contentBase64);
        const tab: WorkspaceEditorTab = {
          path,
          content: "",
          size: raw.size,
          binaryContent: bytes,
          binaryRevision: raw.revision,
          mime: raw.mime,
          savedContent: "",
          status: "saved",
          revision: 0,
        };
        setTabs((current) => {
          const next = current.some((item) => item.path === path) ? current : [...current, tab];
          tabsRef.current = next;
          return next;
        });
        if (shouldActivate) setActivePath(path);
        return true;
      }
      const file = await request<WorkspaceFile>(
        `/api/workspace/file?${folderQuery}path=${encodeURIComponent(relPath)}`,
        workspacePath,
      );
      if (workspacePathRef.current !== openingWorkspace) return false;
      const tab: WorkspaceEditorTab = {
        ...file,
        path,
        savedContent: file.content,
        status: "saved",
        revision: 0,
      };
      setTabs((current) => {
        const next = current.some((item) => item.path === path) ? current : [...current, tab];
        tabsRef.current = next;
        return next;
      });
      if (shouldActivate) setActivePath(path);
      return true;
    } catch (cause) {
      if (!options?.silentIfMissing) {
        setEditorError(cause instanceof Error ? cause.message : String(cause));
      }
      return false;
    } finally {
      openingPathsRef.current.delete(path);
    }
  }

  async function reloadFile(path: string) {
    const folders = activeFoldersRef.current;
    const decoded = decodeFolderTreeKey(path, folders);
    const folderId = decoded.folder?.id;
    const relPath = decoded.relPath;
    const folderQuery = folderId ? `folder=${encodeURIComponent(folderId)}&` : "";
    try {
      if (isBinaryWorkspaceKind(workspaceFileKind(relPath))) {
        const raw = await request<WorkspaceRawFile>(
          `/api/workspace/raw?${folderQuery}path=${encodeURIComponent(relPath)}`,
          workspacePath,
        );
        if (workspacePathRef.current !== workspacePath) return;
        const current = tabsRef.current.find((tab) => tab.path === path);
        if (current?.binaryRevision === raw.revision && current.status === "saved") return;
        updateTab(path, (current) => ({
          ...current,
          content: "",
          binaryContent: fromBase64(raw.contentBase64),
          binaryRevision: raw.revision,
          mime: raw.mime,
          size: raw.size,
          savedContent: "",
          status: "saved",
          revision: current.revision + 1,
          error: undefined,
        }));
        setEditorError("");
        return;
      }
      const file = await request<WorkspaceFile>(
        `/api/workspace/file?${folderQuery}path=${encodeURIComponent(relPath)}`,
        workspacePath,
      );
      if (workspacePathRef.current !== workspacePath) return;
      const current = tabsRef.current.find((tab) => tab.path === path);
      if (current?.savedContent === file.content && current.status === "saved") return;
      updateTab(path, () => ({
        ...file,
        path,
        savedContent: file.content,
        status: "saved",
        revision: (tabsRef.current.find((tab) => tab.path === path)?.revision ?? 0) + 1,
      }));
      setEditorError("");
    } catch (cause) {
      setEditorError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function discardBinaryEditsAndReload(path: string) {
    const tab = tabsRef.current.find((item) => item.path === path);
    if (tab?.binaryRevision) discardedBinaryRevisionsRef.current.set(path, tab.binaryRevision);
    setBinaryEditorPending(path, false);
    setEditorRetry((current) => current + 1);
    await reloadFile(path);
  }

  async function closeTab(path: string) {
    let targetPath = path;
    const followConvertedPath = () => {
      if (tabsRef.current.some((item) => item.path === targetPath)) return;
      targetPath = convertedWorkspaceBinaryPath(path) ?? targetPath;
    };
    let tab = tabsRef.current.find((item) => item.path === path);
    if (tab?.status === "editing") return;
    if (tab?.status === "dirty") {
      if (!await saveFile(targetPath)) return;
      followConvertedPath();
    }
    if (tab?.status === "saving") {
      const pendingSave = savesInFlightRef.current.get(targetPath);
      if (pendingSave && !await pendingSave) return;
      followConvertedPath();
    }
    tab = tabsRef.current.find((item) => item.path === targetPath);
    if (tab?.status === "dirty" && !await saveFile(targetPath)) return;
    if (tab?.status === "error" && !await requestConfirmation({ message: translate("workspace.confirmDiscard", { path: targetPath }), danger: true })) return;
    if (tab?.binaryRevision) {
      discardedBinaryRevisionsRef.current.set(targetPath, tab.binaryRevision);
    }
    const current = tabsRef.current;
    const index = current.findIndex((item) => item.path === targetPath);
    const next = current.filter((item) => item.path !== targetPath);
    tabsRef.current = next;
    setTabs(next);
    if (activePathRef.current === targetPath) {
      setActivePath(next[Math.min(Math.max(index - 1, 0), next.length - 1)]?.path ?? null);
    }
  }

  function editFile(path: string, content: string) {
    updateTab(path, (current) => ({
      ...current,
      content,
      status: "dirty",
      revision: current.revision + 1,
      error: undefined,
    }));
  }

  async function editBinaryFile(path: string, bytes: Uint8Array, sourceRevision: string | undefined): Promise<void> {
    if (sourceRevision !== undefined && discardedBinaryRevisionsRef.current.get(path) === sourceRevision) return;
    // Office editors can finish a debounced save after a workspace watcher has
    // already replaced their bytes with a newer Agent-authored revision. Never
    // let that stale instance turn its old model into a write request.
    const current = tabsRef.current.find((tab) => tab.path === path);
    if (!current) throw new Error(translate("workspace.closedSave"));
    if (sourceRevision === undefined || current.binaryRevision !== sourceRevision) {
      const message = translate("workspace.conflict");
      updateTab(path, (tab) => ({ ...tab, status: "error", error: message }));
      throw new Error(message);
    }
    updateTab(path, (current) => ({
      ...current,
      binaryContent: bytes,
      status: "dirty",
      revision: current.revision + 1,
      error: undefined,
    }));
    if (!await saveFile(path)) throw new Error(tabsRef.current.find((tab) => tab.path === path)?.error ?? translate("workspace.saveFailed"));
  }

  useEffect(() => {
    for (const tab of tabs) {
      if (tab.status !== "dirty" || saveTimersRef.current.has(tab.path)) continue;
      const path = tab.path;
      const timer = window.setTimeout(() => {
        saveTimersRef.current.delete(path);
        void saveFile(path);
      }, 650);
      saveTimersRef.current.set(path, timer);
    }
    for (const [timerPath, pending] of saveTimersRef.current) {
      if (tabs.find((tab) => tab.path === timerPath)?.status !== "dirty") {
        window.clearTimeout(pending);
        saveTimersRef.current.delete(timerPath);
      }
    }
  }, [tabs]);

  useLayoutEffect(() => {
    // Relative paths are only meaningful within one workspace. Invalidate all
    // in-flight listings and discard the previous workspace's tree and tabs
    // before loading the new root, so deleted/foreign files cannot leak over.
    for (const [path, requestId] of directoryRequestIdsRef.current) {
      directoryRequestIdsRef.current.set(path, requestId + 1);
    }
    for (const timer of saveTimersRef.current.values()) window.clearTimeout(timer);
    saveTimersRef.current.clear();
    restoringWorkspaceRef.current = workspacePath;
    const savedPanel = readWorkspacePanelState(panelScope);
    setEntriesByDirectory({});
    setExpandedDirectories(new Set(savedPanel.expandedDirectories));
    setDirectoryRenderLimits({});
    setLoadingDirectories(new Set());
    setDirectoryErrors({});
    pendingChangedDirsRef.current.clear();
    staleTreeWhileHiddenRef.current = false;
    setTabs([]);
    tabsRef.current = [];
    setActivePath(null);
    activePathRef.current = null;
    setTreeFilter(savedPanel.treeFilter);
    setTreeWidth(savedPanel.treeWidth);
    setEditorError("");
    if (propFolders && propFolders.length > 0) {
      for (const directory of workspaceMultiDirectoriesToRefresh(new Set(savedPanel.expandedDirectories), propFolders)) {
        void loadDirectory(directory);
      }
    } else {
      let active = true;
      void request<{ folders?: WorkspaceTreeFolder[] }>("/api/workspace/folders", workspacePath)
        .then((body) => {
          if (!active) return;
          const loaded = Array.isArray(body.folders) ? body.folders : [];
          setFetchedFolders(loaded);
          for (const directory of workspaceMultiDirectoriesToRefresh(new Set(savedPanel.expandedDirectories), loaded)) {
            void loadDirectory(directory);
          }
        })
        .catch(() => {
          if (!active) return;
          setFetchedFolders([]);
          for (const directory of workspaceMultiDirectoriesToRefresh(new Set(savedPanel.expandedDirectories), [])) {
            void loadDirectory(directory);
          }
        });
    }
    if (savedPanel.openTabs.length === 0) {
      restoringWorkspaceRef.current = null;
    } else {
      void (async () => {
        const openedPaths: string[] = [];
        for (const filePath of savedPanel.openTabs) {
          if (workspacePathRef.current !== workspacePath) return;
          if (await openFile(filePath, { silentIfMissing: true, activate: false })) {
            openedPaths.push(filePath);
          }
        }
        if (workspacePathRef.current !== workspacePath) return;
        const restoredActive = savedPanel.activePath && openedPaths.includes(savedPanel.activePath)
          ? savedPanel.activePath
          : (openedPaths[0] ?? null);
        if (restoredActive) {
          setActivePath(restoredActive);
          activePathRef.current = restoredActive;
        }
        restoringWorkspaceRef.current = null;
        writeWorkspacePanelState(panelScope, {
          openTabs: openedPaths,
          activePath: restoredActive,
        });
      })();
    }
  }, [workspacePath, panelScope]);

  useEffect(() => {
    if (!foldersSignature) return;
    if (isMultiFolder && activeFolders[0]) {
      const firstRootKey = encodeFolderTreeKey(activeFolders[0].id, "", true);
      if (![...expandedDirectories].some((key) => key.endsWith("::"))) {
        setExpandedDirectories((current) => new Set([...current, firstRootKey]));
      }
    }
    for (const directory of workspaceMultiDirectoriesToRefresh(expandedDirectories, activeFolders)) {
      void loadDirectory(directory);
    }
  }, [foldersSignature]);

  useEffect(() => {
    if (!workspacePath) return;
    const restoring = restoringWorkspaceRef.current === workspacePath;
    if (panelPersistTimerRef.current !== null) window.clearTimeout(panelPersistTimerRef.current);
    const snapshot = {
      expandedDirectories: [...expandedDirectories],
      treeWidth: clampWorkspaceTreeWidth(treeWidth),
      treeFilter,
      ...(restoring
        ? {}
        : {
          openTabs: tabs.map((tab) => tab.path),
          activePath,
        }),
    };
    const targetWorkspace = panelScope;
    panelPersistTimerRef.current = window.setTimeout(() => {
      panelPersistTimerRef.current = null;
      writeWorkspacePanelState(targetWorkspace, snapshot);
    }, PANEL_STATE_PERSIST_DEBOUNCE_MS);
    return () => {
      if (panelPersistTimerRef.current !== null) {
        window.clearTimeout(panelPersistTimerRef.current);
        panelPersistTimerRef.current = null;
        writeWorkspacePanelState(targetWorkspace, snapshot);
      }
    };
  }, [workspacePath, panelScope, expandedDirectories, treeWidth, treeFilter, tabs, activePath]);

  useEffect(() => {
    if (!visible) return;
    if (staleTreeWhileHiddenRef.current) {
      staleTreeWhileHiddenRef.current = false;
      const pending = [...pendingChangedDirsRef.current];
      pendingChangedDirsRef.current.clear();
      if (pending.length > 0) {
        for (const directory of pending) void loadDirectory(directory);
      } else {
        refreshWorkspaceTree();
      }
    }
  }, [visible]);

  useEffect(() => () => {
    for (const timer of saveTimersRef.current.values()) window.clearTimeout(timer);
    for (const timer of scrollSaveTimersRef.current.values()) window.clearTimeout(timer);
    if (changeFlushTimerRef.current !== null) window.clearTimeout(changeFlushTimerRef.current);
    if (panelPersistTimerRef.current !== null) window.clearTimeout(panelPersistTimerRef.current);
  }, []);

  function scheduleViewPositionSave(
    filePath: string,
    position: { readonly scrollTop: number; readonly lineNumber?: number; readonly column?: number },
  ) {
    if (!workspacePath || !filePath) return;
    const key = `${workspacePath}::${filePath}`;
    const existing = scrollSaveTimersRef.current.get(key);
    if (existing !== undefined) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      scrollSaveTimersRef.current.delete(key);
      writeWorkspaceFileViewPosition(panelScope, filePath, position);
    }, 120);
    scrollSaveTimersRef.current.set(key, timer);
  }

  useLayoutEffect(() => {
    const surface = editorSurfaceRef.current;
    if (!surface || !workspacePath || !activePath) return;
    const saved = readWorkspaceFileViewPosition(panelScope, activePath);
    if (!saved || saved.scrollTop <= 0) {
      surface.scrollTop = 0;
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      if (editorSurfaceRef.current) editorSurfaceRef.current.scrollTop = saved.scrollTop;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [workspacePath, activePath]);

  useEffect(() => {
    const refreshVisibleTree = () => {
      if (document.visibilityState !== "visible" || !visibleRef.current) return;
      const now = Date.now();
      if (now - lastFocusRefreshAtRef.current < FOCUS_TREE_REFRESH_COOLDOWN_MS) return;
      lastFocusRefreshAtRef.current = now;
      refreshWorkspaceTree();
    };
    window.addEventListener("focus", refreshVisibleTree);
    document.addEventListener("visibilitychange", refreshVisibleTree);
    return () => {
      window.removeEventListener("focus", refreshVisibleTree);
      document.removeEventListener("visibilitychange", refreshVisibleTree);
    };
  }, []);

  useEffect(() => {
    const flushPendingDirectories = () => {
      changeFlushTimerRef.current = null;
      if (!visibleRef.current) {
        staleTreeWhileHiddenRef.current = true;
        return;
      }
      const directories = [...pendingChangedDirsRef.current];
      pendingChangedDirsRef.current.clear();
      for (const directory of directories) void loadDirectory(directory);
    };
    const refresh = (event: Event) => {
      const change = (event as CustomEvent<WorkspaceChange>).detail;
      const changedList = change?.prefixedPaths?.length ? change.prefixedPaths : (change?.paths ?? []);
      if (!changedList.length) {
        if (!visibleRef.current) staleTreeWhileHiddenRef.current = true;
        else refreshWorkspaceTree();
        return;
      }
      const folders = activeFoldersRef.current;
      const multi = folders.length > 1;
      const currentEntries = entriesByDirectoryRef.current;
      const changedKeys = new Set<string>();
      for (const rawChanged of changedList) {
        if (multi) {
          const decoded = decodeFolderTreeKey(rawChanged, folders);
          const fid = decoded.folder?.id;
          const rel = decoded.relPath;
          if (fid) {
            changedKeys.add(encodeFolderTreeKey(fid, rel, true));
            const relParent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
            const parentKey = encodeFolderTreeKey(fid, relParent, true);
            if (currentEntries[parentKey]) pendingChangedDirsRef.current.add(parentKey);
          }
        } else {
          changedKeys.add(rawChanged);
          const parent = rawChanged.includes("/") ? rawChanged.slice(0, rawChanged.lastIndexOf("/")) : "";
          if (currentEntries[parent]) pendingChangedDirsRef.current.add(parent);
        }
      }
      if (pendingChangedDirsRef.current.size > 0) {
        if (!visibleRef.current) {
          staleTreeWhileHiddenRef.current = true;
        } else if (changeFlushTimerRef.current === null) {
          changeFlushTimerRef.current = window.setTimeout(flushPendingDirectories, CHANGE_EVENT_COALESCE_MS);
        }
      }
      for (const tab of tabsRef.current) {
        if ((changedKeys.has(tab.path) || change.paths.includes(tab.path)) && (Date.now() - (locallySavedPathsRef.current.get(tab.path) ?? 0) < 1_500)) continue;
        if ((changedKeys.has(tab.path) || change.paths.includes(tab.path)) && tab.status === "saved") void reloadFile(tab.path);
      }
    };
    window.addEventListener("vibe-workspace-changed", refresh);
    const openDiagnosticFile = (event: Event) => {
      const path = (event as CustomEvent<{ path?: unknown }>).detail?.path;
      if (typeof path === "string" && path.trim()) void openFile(path);
    };
    window.addEventListener("vibe-open-workspace-file", openDiagnosticFile);
    return () => {
      window.removeEventListener("vibe-workspace-changed", refresh);
      window.removeEventListener("vibe-open-workspace-file", openDiagnosticFile);
    };
  }, []);

  function toggleDirectory(path: string) {
    const willExpand = !expandedDirectories.has(path);
    setExpandedDirectories((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    // A directory can change on disk while it stays in the tree cache. Read it
    // again whenever it is expanded so deleted files do not remain visible.
    if (willExpand) void loadDirectory(path);
  }

  function renderDirectory(path: string, depth: number): ReactNode {
    // A cached listing can contain files that have since been removed. Never
    // keep rendering it while a fresh listing is in flight (or after a failed
    // refresh), otherwise stale entries look like real workspace files.
    if (loadingDirectories.has(path)) {
      return <div className="workspace-tree__message" style={{ paddingLeft: 20 + depth * 14 }}>{translate("workspace.loading")}</div>;
    }
    if (directoryErrors[path]) {
      return <div className="workspace-tree__message" role="alert" style={{ paddingLeft: 20 + depth * 14 }}>{directoryErrors[path]}</div>;
    }
    const entries = workspaceEntriesForRender(
      entriesByDirectory[path],
      loadingDirectories.has(path),
      Boolean(directoryErrors[path]),
    );
    if (!entries) {
      return null;
    }
    const filter = treeFilter.trim().toLowerCase();
    const visibleEntries = filter
      ? entries.filter((entry) => entry.name.toLowerCase().includes(filter))
      : entries;
    const renderLimit = directoryRenderLimits[path] ?? DIR_RENDER_STEP;
    const slicedEntries = visibleEntries.length > renderLimit
      ? visibleEntries.slice(0, renderLimit)
      : visibleEntries;
    const remainingCount = visibleEntries.length - slicedEntries.length;
    return <>
      {slicedEntries.map((entry) => entry.type === "directory" ? <div key={entry.path}>
        <button
          type="button"
          className="workspace-tree__row"
          data-directory="true"
          aria-expanded={expandedDirectories.has(entry.path)}
          title={decodeFolderTreeKey(entry.path, activeFolders).relPath || entry.name}
          style={{ paddingLeft: 7 + depth * 14 }}
          onClick={() => toggleDirectory(entry.path)}
        >
          {expandedDirectories.has(entry.path) ? <LuChevronDown size={13} /> : <LuChevronRight size={13} />}
          {expandedDirectories.has(entry.path) ? <LuFolderOpen size={14} /> : <LuFolder size={14} />}
          <span>{entry.name}</span>
        </button>
        {expandedDirectories.has(entry.path) && renderDirectory(entry.path, depth + 1)}
      </div> : <button
        type="button"
        key={entry.path}
        className="workspace-tree__row"
        data-active={activePath === entry.path}
        title={(() => {
          const d = decodeFolderTreeKey(entry.path, activeFolders);
          return isMultiFolder && d.folder ? `${d.folder.alias}/${d.relPath}` : d.relPath;
        })()}
        style={{ paddingLeft: 21 + depth * 14 }}
        onClick={() => {
          setActiveDiff(null);
          void openFile(entry.path);
        }}
      >
        <WorkspaceFileIcon path={decodeFolderTreeKey(entry.path, activeFolders).relPath} />
        <span>{entry.name}</span>
        {tabs.find((tab) => tab.path === entry.path)?.status === "dirty" && <i aria-label={translate("workspace.unsaved")} />}
      </button>)}
      {remainingCount > 0 && <button
        type="button"
        className="workspace-tree__showmore"
        onClick={() => setDirectoryRenderLimits((current) => ({
          ...current,
          [path]: (current[path] ?? DIR_RENDER_STEP) + DIR_RENDER_STEP,
        }))}
      >
        {translate("workspace.showMore", { count: remainingCount })}
      </button>}
      {visibleEntries.length === 0 && <div className="workspace-tree__message" style={{ paddingLeft: 21 + depth * 14 }}>{translate("workspace.noMatch")}</div>}
    </>;
  }

  const tabLabels = buildWorkspaceTabLabels(tabs.map((tab) => tab.path), activeFolders);
  const tabMetaByPath = new Map(tabLabels.map((item) => [item.path, item]));
  const activeTab = tabs.find((tab) => tab.path === activePath) ?? null;
  const activeMeta = activeTab ? (tabMetaByPath.get(activeTab.path) ?? null) : null;
  const activeLines = activeTab?.content.split("\n") ?? [];
  const activeKind = activeMeta ? workspaceFileKind(activeMeta.relPath) : null;
  const activeFolderId = activeTab ? decodeFolderTreeKey(activeTab.path, activeFolders).folder?.id : undefined;

  useEffect(() => {
    if (!activePath) return;
    tabElementsRef.current.get(activePath)?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    });
  }, [activePath, tabs.length]);
  const startTreeResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    treeResizeRef.current = { startX: event.clientX, startWidth: treeWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveTreeResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!treeResizeRef.current) return;
    setTreeWidth(Math.max(145, Math.min(360, treeResizeRef.current.startWidth + event.clientX - treeResizeRef.current.startX)));
  };
  const stopTreeResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!treeResizeRef.current) return;
    treeResizeRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return <section className="workspace-panel" aria-label={translate("workspace.files")}>
    <aside className="workspace-tree" style={{ width: treeWidth }}>
      <div className="workspace-tree__heading">
        <span>{translate("workspace.explorer")}</span>
        <button type="button" title={translate("workspace.refresh")} aria-label={translate("workspace.refresh")} onClick={refreshWorkspaceTree}>
          <LuRefreshCw size={13} />
        </button>
      </div>
      <label className="workspace-tree__filter">
        <input value={treeFilter} onChange={(event) => setTreeFilter(event.target.value)} placeholder={translate("workspace.filter")} aria-label={translate("workspace.filter")} />
      </label>
      <div className="workspace-tree__list" aria-busy={!isMultiFolder && loadingDirectories.has("")}>
        {changedFiles.length > 0 && <div className="workspace-tree__section">
          <button
            type="button"
            className="workspace-tree__section-head"
            aria-expanded={changedSectionExpanded}
            onClick={() => setChangedSectionExpanded((current) => !current)}
          >
            {changedSectionExpanded ? <LuChevronDown size={13} /> : <LuChevronRight size={13} />}
            <span>{translate("workspace.changedFiles")}</span>
            <span className="workspace-tree__section-count">{filteredChangedFiles.length}</span>
          </button>
          {changedSectionExpanded && (() => {
            const renderChangedNodes = (nodes: readonly ChangedFileTreeNode[], depth: number): ReactNode =>
              nodes.map((node) => {
                if (node.kind === "dir") {
                  const expanded = !collapsedChangedDirs.has(node.path);
                  return <div key={`cdir:${node.path}`}>
                    <button
                      type="button"
                      className="workspace-tree__row"
                      data-directory="true"
                      aria-expanded={expanded}
                      style={{ paddingLeft: 7 + depth * 14 }}
                      onClick={() => setCollapsedChangedDirs((current) => {
                        const next = new Set(current);
                        if (next.has(node.path)) next.delete(node.path);
                        else next.add(node.path);
                        return next;
                      })}
                    >
                      {expanded ? <LuChevronDown size={13} /> : <LuChevronRight size={13} />}
                      {expanded ? <LuFolderOpen size={14} /> : <LuFolder size={14} />}
                      <span>{node.name}</span>
                    </button>
                    {expanded && renderChangedNodes(node.children, depth + 1)}
                  </div>;
                }
                return <button
                  key={`cfile:${node.path}`}
                  type="button"
                  className="workspace-tree__row"
                  data-active={activeDiff?.path === node.path}
                  title={node.path}
                  style={{ paddingLeft: 21 + depth * 14 }}
                  onClick={() => openChangedFileDiff(node.file)}
                >
                  <WorkspaceFileIcon path={node.path} />
                  <span>{node.name}</span>
                  {(typeof node.file.added === "number" || typeof node.file.removed === "number") && (
                    <span className="workspace-tree__diff-stats">
                      {typeof node.file.added === "number" && node.file.added > 0 && <span className="workspace-tree__diff-add">+{node.file.added}</span>}
                      {typeof node.file.removed === "number" && node.file.removed > 0 && <span className="workspace-tree__diff-del">-{node.file.removed}</span>}
                    </span>
                  )}
                </button>;
              });
            return filteredChangedFiles.length > 0
              ? renderChangedNodes(changedTree, 0)
              : <div className="workspace-tree__message">{translate("workspace.noMatch")}</div>;
          })()}
        </div>}
        <div className="workspace-tree__section">
          {changedFiles.length > 0 && <button
            type="button"
            className="workspace-tree__section-head"
            aria-expanded={allSectionExpanded}
            onClick={() => setAllSectionExpanded((current) => !current)}
          >
            {allSectionExpanded ? <LuChevronDown size={13} /> : <LuChevronRight size={13} />}
            <span>{translate("workspace.allFiles")}</span>
          </button>}
          {allSectionExpanded && (isMultiFolder ? activeFolders.map((folder) => {
            const rootKey = encodeFolderTreeKey(folder.id, "", true);
            const expanded = expandedDirectories.has(rootKey);
            return <div className="workspace-tree__root-group" key={folder.id}>
              <button
                type="button"
                className="workspace-tree__row workspace-tree__root-row"
                data-directory="true"
                aria-expanded={expanded}
                title={folder.path}
                style={{ paddingLeft: 7 }}
                onClick={() => toggleDirectory(rootKey)}
              >
                {expanded ? <LuChevronDown size={13} /> : <LuChevronRight size={13} />}
                {expanded ? <LuFolderOpen size={14} /> : <LuFolder size={14} />}
                <span className="workspace-tree__root-alias">{folder.alias}</span>
              </button>
              {expanded && renderDirectory(rootKey, 1)}
            </div>;
          }) : <>
            {renderDirectory("", 0)}
            {entriesByDirectory[""]?.length === 0 && <div className="workspace-tree__message">{translate("workspace.empty")}</div>}
          </>)}
        </div>
      </div>
    </aside>
    <div
      className="workspace-panel__resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={translate("workspace.resize")}
      onPointerDown={startTreeResize}
      onPointerMove={moveTreeResize}
      onPointerUp={stopTreeResize}
      onPointerCancel={stopTreeResize}
    />
    <main className="workspace-editor">
      {tabs.length > 0 && <div
        ref={tabsScrollerRef}
        className="workspace-editor__tabs"
        role="tablist"
        aria-label={translate("workspace.openFiles")}
        onWheel={(event) => {
          const el = tabsScrollerRef.current;
          if (!el || el.scrollWidth <= el.clientWidth) return;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
            el.scrollLeft += event.deltaY;
          }
        }}
      >
        {tabs.map((tab) => {
          const meta = tabMetaByPath.get(tab.path)!;
          return <div
            ref={(node) => {
              if (node) tabElementsRef.current.set(tab.path, node);
              else tabElementsRef.current.delete(tab.path);
            }}
            className="workspace-editor__tab"
            data-active={activePath === tab.path}
            key={tab.path}
            onAuxClick={(event) => {
              if (event.button === 1 && tab.status !== "editing") {
                event.preventDefault();
                void closeTab(tab.path);
              }
            }}
          >
            <button type="button" role="tab" aria-selected={!activeDiff && activePath === tab.path} title={meta.display} onClick={() => { setActiveDiff(null); setActivePath(tab.path); }}>
              <WorkspaceFileIcon path={meta.relPath} /><span>{meta.name}</span>{meta.disambiguator && <em className="workspace-editor__tab-folder">{meta.disambiguator}</em>}{tab.status === "dirty" && <i aria-label={translate("workspace.unsaved")} />}
            </button>
            <button type="button" className="workspace-editor__close" aria-label={`${translate("workspace.close")} ${meta.display}`} title={tab.status === "editing" ? translate("workspace.waitSave") : translate("workspace.close")} disabled={tab.status === "editing"} onClick={() => void closeTab(tab.path)}><LuX size={13} /></button>
          </div>;
        })}
      </div>}
      {activeDiff ? <>
        <div className="workspace-editor__toolbar">
          <div className="workspace-editor__breadcrumb" title={activeDiff.path}>
            <LuFileDiff size={13} aria-hidden="true" />
            <WorkspaceFileIcon path={activeDiff.path} />
            <span className="workspace-editor__breadcrumb-path">
              <span className="workspace-editor__breadcrumb-name">{activeDiff.path}</span>
            </span>
            {(typeof activeDiff.added === "number" || typeof activeDiff.removed === "number") && (
              <span className="workspace-tree__diff-stats">
                {typeof activeDiff.added === "number" && <span className="workspace-tree__diff-add">+{activeDiff.added}</span>}
                {typeof activeDiff.removed === "number" && <span className="workspace-tree__diff-del">-{activeDiff.removed}</span>}
              </span>
            )}
          </div>
          <button
            type="button"
            className="workspace-editor__diff-action"
            onClick={() => {
              const target = activeDiff.path;
              setActiveDiff(null);
              void openFile(target);
            }}
          >{translate("workspace.editFile")}</button>
          <button type="button" title={translate("workspace.close")} aria-label={translate("workspace.close")} onClick={() => setActiveDiff(null)}>
            <LuX size={13} />
          </button>
        </div>
        <div className="workspace-editor__surface" data-editor-kind="text">
          {activeDiff.status === "loading" ? (
            <div className="workspace-editor__loading">{translate("workspace.loadingDiff")}</div>
          ) : activeDiff.status === "error" ? (
            <div className="workspace-editor__welcome"><p role="alert">{activeDiff.error}</p></div>
          ) : activeDiff.skippedReason ? (
            <div className="workspace-editor__welcome"><p>{translate("workspace.diffUnavailable")}</p></div>
          ) : (
            <WorkspaceFileEditorBoundary key={`diff:${activeDiff.path}:${editorRetry}`} onRetry={() => setEditorRetry((current) => current + 1)}>
              <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingDiff")}</div>}>
                <WorkspaceMonacoDiffEditor
                  path={activeDiff.path}
                  original={activeDiff.before}
                  modified={activeDiff.after}
                />
              </Suspense>
            </WorkspaceFileEditorBoundary>
          )}
        </div>
      </> : activeTab && activeMeta ? <>
        <div className="workspace-editor__toolbar">
          <div className="workspace-editor__breadcrumb" title={activeMeta.display}>
            <WorkspaceFileIcon path={activeMeta.relPath} />
            <span className="workspace-editor__breadcrumb-path">
              {activeMeta.display.includes("/") ? <>
                <span className="workspace-editor__breadcrumb-dir">
                  {activeMeta.display.slice(0, activeMeta.display.lastIndexOf("/") + 1).replace(/\//g, " / ")}
                </span>
                <span className="workspace-editor__breadcrumb-name">{activeMeta.name}</span>
              </> : <span className="workspace-editor__breadcrumb-name">{activeMeta.name}</span>}
            </span>
          </div>
          <span className={`workspace-editor__save-state is-${activeTab.status}`}>
            {activeTab.status === "editing" ? translate("workspace.editing") : activeTab.status === "dirty" ? translate("workspace.unsaved") : activeTab.status === "saving" ? translate("workspace.saving") : activeTab.status === "error" ? translate("workspace.saveError") : translate("workspace.saved")}
          </span>
          <button type="button" title={translate("workspace.saveNow")} aria-label={translate("workspace.saveNow")} disabled={activeTab.status !== "dirty"} onClick={() => void saveFile(activeTab.path)}><LuSave size={13} /></button>
        </div>
        {activeTab.error && <div className="workspace-editor__error" role="alert">
          <span>{activeTab.error}</span>
          <button type="button" onClick={() => activeKind && isBinaryWorkspaceKind(activeKind) ? void discardBinaryEditsAndReload(activeTab.path) : void reloadFile(activeTab.path)}>{translate("workspace.reload")}</button>
          {!activeTab.error.includes(translate("workspace.conflict")) && <button type="button" onClick={() => updateTab(activeTab.path, (current) => ({ ...current, status: "dirty", error: undefined }))}>{translate("workspace.retrySave")}</button>}
        </div>}
        <div
          ref={editorSurfaceRef}
          onScroll={(event) => {
            if (!activeTab) return;
            scheduleViewPositionSave(activeTab.path, { scrollTop: event.currentTarget.scrollTop });
          }}
          className={`workspace-editor__surface${activeKind === "spreadsheet" || activeKind === "word" || activeKind === "slides" || activeKind === "legacy-word" || activeKind === "legacy-office" ? " is-office" : ""}`}
          data-editor-kind={activeKind ?? "empty"}
        >
          <WorkspaceFileEditorBoundary key={`${activeTab.path}:${editorRetry}`} onRetry={() => setEditorRetry((current) => current + 1)}>
          {activeKind === "spreadsheet" && activeTab.binaryContent ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingSheet")}</div>}>
            <SpreadsheetEditor
              key={`${activeTab.path}:${activeTab.binaryRevision ?? "initial"}`}
              path={activeMeta.relPath}
              bytes={activeTab.binaryContent}
              onSave={(bytes) => editBinaryFile(activeTab.path, bytes, activeTab.binaryRevision)}
              onPendingChange={(pending) => setBinaryEditorPending(activeTab.path, pending)}
            />
          </Suspense> : activeKind === "word" && activeTab.binaryContent ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingWord")}</div>}>
            <WordEditor
              key={`${activeTab.path}:${activeTab.binaryRevision ?? "initial"}`}
              bytes={activeTab.binaryContent}
              onSave={(bytes) => editBinaryFile(activeTab.path, bytes, activeTab.binaryRevision)}
              onPendingChange={(pending) => setBinaryEditorPending(activeTab.path, pending)}
            />
          </Suspense> : activeKind === "slides" && activeTab.binaryContent ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingSlides")}</div>}>
            <SlidesEditor
              key={`${activeTab.path}:${activeTab.binaryRevision ?? "initial"}`}
              path={activeMeta.relPath}
              workspacePath={workspacePath}
              bytes={activeTab.binaryContent}
              onSave={(bytes) => editBinaryFile(activeTab.path, bytes, activeTab.binaryRevision)}
              onPendingChange={(pending) => setBinaryEditorPending(activeTab.path, pending)}
            />
          </Suspense> : activeKind === "legacy-word" && activeTab.binaryContent ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingDoc")}</div>}>
            <LegacyWordEditor
              key={`${activeTab.path}:${activeTab.binaryRevision ?? "initial"}`}
              bytes={activeTab.binaryContent}
              path={activeMeta.relPath}
              onSave={(bytes) => editBinaryFile(activeTab.path, bytes, activeTab.binaryRevision)}
              onPendingChange={(pending) => setBinaryEditorPending(activeTab.path, pending)}
            />
          </Suspense> : activeKind === "legacy-office" && activeTab.binaryContent ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingOffice")}</div>}>
            <ExtendedOfficeEditor
              key={`${activeTab.path}:${activeTab.binaryRevision ?? "initial"}`}
              bytes={activeTab.binaryContent}
              path={activeMeta.relPath}
              onSave={(bytes) => editBinaryFile(activeTab.path, bytes, activeTab.binaryRevision)}
              onPendingChange={(pending) => setBinaryEditorPending(activeTab.path, pending)}
            />
          </Suspense> : activeKind === "image" || activeKind === "video" || activeKind === "audio" ? activeTab.binaryContent ? <WorkspaceBinaryPreview bytes={activeTab.binaryContent} path={activeMeta.relPath} mime={activeTab.mime ?? "application/octet-stream"} /> : null : activeKind === "markdown" ? <WorkspaceEditorBoundary
            key={`${activeTab.path}:${editorRetry}`}
            value={activeTab.content}
            onChange={(value) => editFile(activeTab.path, value)}
            onSave={() => void saveFile(activeTab.path)}
            onRetry={() => setEditorRetry((current) => current + 1)}
          ><Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingMarkdown")}</div>}>
            <WorkspaceMarkdown key={`${workspacePath}::${activeTab.path}`} folderId={activeFolderId} visible={visible} initialScrollTop={readWorkspaceFileViewPosition(panelScope, activeTab.path)?.scrollTop ?? 0} onScrollPositionChange={(scrollTop) => scheduleViewPositionSave(activeTab.path, { scrollTop })}
              path={activeMeta.relPath}
              workspacePath={workspacePath}
              content={activeTab.content}
              onChange={(value) => editFile(activeTab.path, value)}
              onSave={() => void saveFile(activeTab.path)}
            />
          </Suspense></WorkspaceEditorBoundary> : <WorkspaceEditorBoundary
            key={`${activeTab.path}:${editorRetry}`}
            value={activeTab.content}
            onChange={(value) => editFile(activeTab.path, value)}
            onSave={() => void saveFile(activeTab.path)}
            onRetry={() => setEditorRetry((current) => current + 1)}
          >
            <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingCode")}</div>}>
              <WorkspaceMonacoEditor
                path={activeMeta.relPath}
                value={activeTab.content}
                onChange={(value) => editFile(activeTab.path, value)}
                onSave={() => void saveFile(activeTab.path)}
                initialViewPosition={readWorkspaceFileViewPosition(panelScope, activeTab.path)}
                onViewPositionChange={(_filePath, position) => scheduleViewPositionSave(activeTab.path, position)}
              />
            </Suspense>
          </WorkspaceEditorBoundary>}
          </WorkspaceFileEditorBoundary>
        </div>
      </> : <div className="workspace-editor__welcome">
        {editorError ? <><p role="alert">{translate("workspace.openError", { error: editorError })}</p><button type="button" onClick={() => setEditorError("")}>{translate("workspace.close")}</button></> : <p>{translate("workspace.startEditing")}</p>}
      </div>}
      <footer className="workspace-editor__statusbar">
        <span>{!activeTab ? translate("workspace.workspace") : activeKind === "spreadsheet" ? translate("workspace.spreadsheet") : activeKind === "word" || activeKind === "legacy-word" ? translate("workspace.word") : activeKind === "slides" ? translate("workspace.slides") : activeKind === "markdown" ? translate("workspace.markdownLines", { count: activeLines.length }) : activeKind && isBinaryWorkspaceKind(activeKind) ? translate("workspace.preview") : `${activeLines.length}`}</span>
        <span>{activeTab ? `${formatNumber(activeTab.size)} B` : translate("workspace.expand")}</span>
      </footer>
    </main>
  </section>;
});
