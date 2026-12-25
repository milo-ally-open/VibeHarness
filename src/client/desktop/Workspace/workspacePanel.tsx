import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import {
  LuChevronDown,
  LuChevronRight,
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
  readWorkspacePanelState,
  writeWorkspacePanelState,
} from "../Renderer/uiStateStorage.js";
import { workspaceDirectoriesToRefresh, workspaceEntriesForRender } from "./workspaceTree.js";
import { WorkspaceFileIcon } from "./workspaceFileIcon.js";
import { convertedWorkspaceBinaryPath, isBinaryWorkspaceKind, workspaceFileKind } from "./workspaceFileKind.js";
import "./workspacePanel.css";

const WorkspaceMonacoEditor = lazy(async () => {
  const module = await import("./workspaceMonacoEditor.js");
  return { default: module.WorkspaceMonacoEditor };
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
    console.error("Workspace code editor failed to render", error);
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
  if (kind === "image") return <div className="workspace-media"><img src={url} alt={path} /></div>;
  if (kind === "video") return <div className="workspace-media"><video src={url} controls /></div>;
  if (kind === "audio") return <div className="workspace-media"><audio src={url} controls /></div>;
  return null;
}

type WorkspaceChange = {
  readonly paths: readonly string[];
};

async function request<T>(path: string, workspacePath: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (workspacePath.trim()) headers.set("x-vibeharness-workspace", workspacePath);
  const response = await fetch(path, { ...init, headers });
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value;
}

export function WorkspacePanel({ workspacePath }: { readonly workspacePath: string }) {
  const [entriesByDirectory, setEntriesByDirectory] = useState<Record<string, readonly WorkspaceEntry[]>>({});
  const [expandedDirectories, setExpandedDirectories] = useState<ReadonlySet<string>>(new Set());
  const [loadingDirectories, setLoadingDirectories] = useState<ReadonlySet<string>>(new Set());
  const [directoryErrors, setDirectoryErrors] = useState<Record<string, string>>({});
  const [tabs, setTabs] = useState<readonly WorkspaceEditorTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [editorError, setEditorError] = useState("");
  const [editorRetry, setEditorRetry] = useState(0);
  const [treeFilter, setTreeFilter] = useState("");
  const [treeWidth, setTreeWidth] = useState(190);
  const treeResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const tabsRef = useRef<readonly WorkspaceEditorTab[]>(tabs);
  const activePathRef = useRef<string | null>(activePath);
  const workspacePathRef = useRef(workspacePath);
  workspacePathRef.current = workspacePath;
  const locallySavedPathsRef = useRef(new Set<string>());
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
    try {
      const result = await request<{ entries: WorkspaceEntry[] }>(
        `/api/workspace/files?path=${encodeURIComponent(path)}`,
        workspacePath,
      );
      if (directoryRequestIdsRef.current.get(path) === requestId) {
        setEntriesByDirectory((current) => ({ ...current, [path]: result.entries }));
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
    for (const path of workspaceDirectoriesToRefresh(expandedDirectories)) {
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
    updateTab(path, (current) => current.revision === snapshot.revision
      ? { ...current, status: "saving", error: undefined }
      : current);
    const binaryKind = isBinaryWorkspaceKind(workspaceFileKind(path));
    const convertedPath = convertedWorkspaceBinaryPath(path);
    const convertedBinary = convertedPath !== null;
    const binarySavePath = convertedPath ?? path;
    const save = (binaryKind ? request<{ path: string; revision: string; size: number }>(`/api/workspace/raw`, workspacePath, {
      method: convertedBinary ? "POST" : "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: binarySavePath,
        contentBase64: toBase64(snapshot.binaryContent ?? new Uint8Array()),
        ...(convertedBinary ? {} : { expectedRevision: snapshot.binaryRevision }),
      }),
    }).then((saved) => {
      if (workspacePathRef.current !== savingWorkspace) return true;
      updateTab(path, (current) => ({
        ...current,
        path: saved.path,
        savedContent: current.content,
        binaryRevision: saved.revision,
        size: saved.size,
        status: current.revision === snapshot.revision ? "saved" : "dirty",
        error: undefined,
      }));
      if (convertedBinary) {
        activePathRef.current = saved.path;
        setActivePath(saved.path);
      }
      locallySavedPathsRef.current.add(saved.path);
      window.dispatchEvent(new CustomEvent("vibe-workspace-changed", { detail: { paths: [saved.path] } }));
      return true;
    }) : request<WorkspaceFile>(`/api/workspace/file`, workspacePath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path,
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
      locallySavedPathsRef.current.add(path);
      window.dispatchEvent(new CustomEvent("vibe-workspace-changed", { detail: { paths: [path] } }));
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

  async function openFile(path: string, options?: { readonly silentIfMissing?: boolean }): Promise<boolean> {
    const existing = tabsRef.current.find((tab) => tab.path === path);
    if (existing) {
      setActivePath(path);
      return true;
    }
    if (openingPathsRef.current.has(path)) return false;
    openingPathsRef.current.add(path);
    const openingWorkspace = workspacePath;
    if (!options?.silentIfMissing) setEditorError("");
    try {
      const kind = workspaceFileKind(path);
      if (isBinaryWorkspaceKind(kind)) {
        const raw = await request<WorkspaceRawFile>(`/api/workspace/raw?path=${encodeURIComponent(path)}`, workspacePath);
        if (workspacePathRef.current !== openingWorkspace) return false;
        const bytes = fromBase64(raw.contentBase64);
        const tab: WorkspaceEditorTab = {
          path: raw.path,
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
        setActivePath(path);
        return true;
      }
      const file = await request<WorkspaceFile>(
        `/api/workspace/file?path=${encodeURIComponent(path)}`,
        workspacePath,
      );
      if (workspacePathRef.current !== openingWorkspace) return false;
      const tab: WorkspaceEditorTab = {
        ...file,
        savedContent: file.content,
        status: "saved",
        revision: 0,
      };
      setTabs((current) => {
        const next = current.some((item) => item.path === path) ? current : [...current, tab];
        tabsRef.current = next;
        return next;
      });
      setActivePath(path);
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
    try {
      if (isBinaryWorkspaceKind(workspaceFileKind(path))) {
        const raw = await request<WorkspaceRawFile>(`/api/workspace/raw?path=${encodeURIComponent(path)}`, workspacePath);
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
        `/api/workspace/file?path=${encodeURIComponent(path)}`,
        workspacePath,
      );
      if (workspacePathRef.current !== workspacePath) return;
      const current = tabsRef.current.find((tab) => tab.path === path);
      if (current?.savedContent === file.content && current.status === "saved") return;
      updateTab(path, () => ({
        ...file,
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
    if (tab?.status === "error" && !window.confirm(translate("workspace.confirmDiscard", { path: targetPath }))) return;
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
    const savedPanel = readWorkspacePanelState(workspacePath);
    setEntriesByDirectory({});
    setExpandedDirectories(new Set(savedPanel.expandedDirectories));
    setLoadingDirectories(new Set());
    setDirectoryErrors({});
    setTabs([]);
    tabsRef.current = [];
    setActivePath(null);
    activePathRef.current = null;
    setTreeFilter(savedPanel.treeFilter);
    setTreeWidth(savedPanel.treeWidth);
    setEditorError("");
    for (const directory of workspaceDirectoriesToRefresh(new Set(savedPanel.expandedDirectories))) {
      void loadDirectory(directory);
    }
    if (savedPanel.openTabs.length === 0) {
      restoringWorkspaceRef.current = null;
    } else {
      void (async () => {
        const openedPaths: string[] = [];
        for (const filePath of savedPanel.openTabs) {
          if (workspacePathRef.current !== workspacePath) return;
          if (await openFile(filePath, { silentIfMissing: true })) {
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
        writeWorkspacePanelState(workspacePath, {
          openTabs: openedPaths,
          activePath: restoredActive,
        });
      })();
    }
  }, [workspacePath]);

  useEffect(() => {
    if (!workspacePath) return;
    const restoring = restoringWorkspaceRef.current === workspacePath;
    writeWorkspacePanelState(workspacePath, {
      expandedDirectories: [...expandedDirectories],
      treeWidth: clampWorkspaceTreeWidth(treeWidth),
      treeFilter,
      ...(restoring
        ? {}
        : {
          openTabs: tabs.map((tab) => tab.path),
          activePath,
        }),
    });
  }, [workspacePath, expandedDirectories, treeWidth, treeFilter, tabs, activePath]);

  useEffect(() => () => {
    for (const timer of saveTimersRef.current.values()) window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const refreshVisibleTree = () => {
      if (document.visibilityState === "visible") refreshWorkspaceTree();
    };
    window.addEventListener("focus", refreshVisibleTree);
    document.addEventListener("visibilitychange", refreshVisibleTree);
    return () => {
      window.removeEventListener("focus", refreshVisibleTree);
      document.removeEventListener("visibilitychange", refreshVisibleTree);
    };
  }, [expandedDirectories]);

  useEffect(() => {
    const refresh = (event: Event) => {
      const change = (event as CustomEvent<WorkspaceChange>).detail;
      if (!change?.paths.length) return;
      const affectedDirectories = new Set<string>();
      for (const changedPath of change.paths) {
        const parent = changedPath.includes("/") ? changedPath.slice(0, changedPath.lastIndexOf("/")) : "";
        if (entriesByDirectory[parent]) affectedDirectories.add(parent);
      }
      for (const directory of affectedDirectories) void loadDirectory(directory);
      for (const tab of tabsRef.current) {
        if (change.paths.includes(tab.path) && locallySavedPathsRef.current.delete(tab.path)) continue;
        if (change.paths.includes(tab.path) && tab.status === "saved") void reloadFile(tab.path);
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
  }, [entriesByDirectory, expandedDirectories]);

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
    return <>
      {visibleEntries.map((entry) => entry.type === "directory" ? <div key={entry.path}>
        <button
          type="button"
          className="workspace-tree__row"
          data-directory="true"
          aria-expanded={expandedDirectories.has(entry.path)}
          title={entry.path}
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
        title={entry.path}
        style={{ paddingLeft: 21 + depth * 14 }}
        onClick={() => void openFile(entry.path)}
      >
        <WorkspaceFileIcon path={entry.path} />
        <span>{entry.name}</span>
        {tabs.find((tab) => tab.path === entry.path)?.status === "dirty" && <i aria-label={translate("workspace.unsaved")} />}
      </button>)}
      {visibleEntries.length === 0 && <div className="workspace-tree__message" style={{ paddingLeft: 21 + depth * 14 }}>{translate("workspace.noMatch")}</div>}
    </>;
  }

  const activeTab = tabs.find((tab) => tab.path === activePath) ?? null;
  const activeLines = activeTab?.content.split("\n") ?? [];
  const activeKind = activeTab ? workspaceFileKind(activeTab.path) : null;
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
      <div className="workspace-tree__list" aria-busy={loadingDirectories.has("")}>
        {renderDirectory("", 0)}
        {entriesByDirectory[""]?.length === 0 && <div className="workspace-tree__message">{translate("workspace.empty")}</div>}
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
      {tabs.length > 0 && <div className="workspace-editor__tabs" role="tablist" aria-label={translate("workspace.openFiles")}>
        {tabs.map((tab) => <div className="workspace-editor__tab" data-active={activePath === tab.path} key={tab.path}>
          <button type="button" role="tab" aria-selected={activePath === tab.path} title={tab.path} onClick={() => setActivePath(tab.path)}>
            <WorkspaceFileIcon path={tab.path} /><span>{tab.path.split("/").at(-1)}</span>{tab.status === "dirty" && <i aria-label={translate("workspace.unsaved")} />}
          </button>
          <button type="button" className="workspace-editor__close" aria-label={`${translate("workspace.close")} ${tab.path}`} title={tab.status === "editing" ? translate("workspace.waitSave") : translate("workspace.close")} disabled={tab.status === "editing"} onClick={() => void closeTab(tab.path)}><LuX size={13} /></button>
        </div>)}
      </div>}
      {activeTab ? <>
        <div className="workspace-editor__toolbar">
          <span title={activeTab.path}>{activeTab.path}</span>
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
        <div className={`workspace-editor__surface${activeKind === "spreadsheet" || activeKind === "word" || activeKind === "slides" || activeKind === "legacy-word" || activeKind === "legacy-office" ? " is-office" : ""}`}>
          <WorkspaceFileEditorBoundary key={`${activeTab.path}:${editorRetry}`} onRetry={() => setEditorRetry((current) => current + 1)}>
          {activeKind === "spreadsheet" && activeTab.binaryContent ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingSheet")}</div>}>
            <SpreadsheetEditor
              key={`${activeTab.path}:${activeTab.binaryRevision ?? "initial"}`}
              path={activeTab.path}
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
              path={activeTab.path}
              workspacePath={workspacePath}
              bytes={activeTab.binaryContent}
              onSave={(bytes) => editBinaryFile(activeTab.path, bytes, activeTab.binaryRevision)}
              onPendingChange={(pending) => setBinaryEditorPending(activeTab.path, pending)}
            />
          </Suspense> : activeKind === "legacy-word" && activeTab.binaryContent ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingDoc")}</div>}>
            <LegacyWordEditor
              key={`${activeTab.path}:${activeTab.binaryRevision ?? "initial"}`}
              bytes={activeTab.binaryContent}
              path={activeTab.path}
              onSave={(bytes) => editBinaryFile(activeTab.path, bytes, activeTab.binaryRevision)}
              onPendingChange={(pending) => setBinaryEditorPending(activeTab.path, pending)}
            />
          </Suspense> : activeKind === "legacy-office" && activeTab.binaryContent ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingOffice")}</div>}>
            <ExtendedOfficeEditor
              key={`${activeTab.path}:${activeTab.binaryRevision ?? "initial"}`}
              bytes={activeTab.binaryContent}
              path={activeTab.path}
              onSave={(bytes) => editBinaryFile(activeTab.path, bytes, activeTab.binaryRevision)}
              onPendingChange={(pending) => setBinaryEditorPending(activeTab.path, pending)}
            />
          </Suspense> : activeKind === "image" || activeKind === "video" || activeKind === "audio" ? activeTab.binaryContent ? <WorkspaceBinaryPreview bytes={activeTab.binaryContent} path={activeTab.path} mime={activeTab.mime ?? "application/octet-stream"} /> : null : activeKind === "markdown" ? <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingMarkdown")}</div>}>
            <WorkspaceMarkdown
              path={activeTab.path}
              workspacePath={workspacePath}
              content={activeTab.content}
              onChange={(value) => editFile(activeTab.path, value)}
              onSave={() => void saveFile(activeTab.path)}
            />
          </Suspense> : <WorkspaceEditorBoundary
            key={`${activeTab.path}:${editorRetry}`}
            value={activeTab.content}
            onChange={(value) => editFile(activeTab.path, value)}
            onSave={() => void saveFile(activeTab.path)}
            onRetry={() => setEditorRetry((current) => current + 1)}
          >
            <Suspense fallback={<div className="workspace-editor__loading">{translate("workspace.loadingCode")}</div>}>
              <WorkspaceMonacoEditor
                path={activeTab.path}
                value={activeTab.content}
                onChange={(value) => editFile(activeTab.path, value)}
                onSave={() => void saveFile(activeTab.path)}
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
}
