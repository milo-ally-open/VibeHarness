import { Component, lazy, Suspense, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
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
import { workspaceDirectoriesToRefresh } from "./workspaceTree.js";
import "./workspacePanel.css";

const WorkspaceMonacoEditor = lazy(async () => {
  const module = await import("./workspaceMonacoEditor.js");
  return { default: module.WorkspaceMonacoEditor };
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
          <strong>代码编辑器加载失败</strong>
          <span>{this.state.error.message || "未知错误"}</span>
          <button type="button" onClick={this.props.onRetry}>重试代码编辑器</button>
        </div>
        <textarea
          aria-label="文件内容（代码编辑器备用模式）"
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

function WorkspaceFileIcon({ path }: { readonly path: string }) {
  const name = path.split("/").at(-1)?.toLowerCase() ?? "";
  const extension = name.includes(".") ? name.split(".").at(-1) ?? "" : "";
  const known: Record<string, { label: string; color: string }> = {
    ts: { label: "TS", color: "#3178c6" }, tsx: { label: "TS", color: "#3178c6" },
    js: { label: "JS", color: "#e8c547" }, jsx: { label: "JS", color: "#e8c547" },
    json: { label: "{}", color: "#e8c547" }, jsonc: { label: "{}", color: "#e8c547" },
    md: { label: "M↓", color: "#519aba" }, mdx: { label: "M↓", color: "#519aba" },
    css: { label: "#", color: "#519aba" }, scss: { label: "#", color: "#cd6799" },
    html: { label: "<> ", color: "#e37933" }, htm: { label: "<> ", color: "#e37933" },
    py: { label: "Py", color: "#4584b6" }, rs: { label: "Rs", color: "#dea584" },
    go: { label: "Go", color: "#00add8" }, yml: { label: "Y", color: "#cb171e" },
    yaml: { label: "Y", color: "#cb171e" }, sh: { label: "$", color: "#89e051" },
    lock: { label: "{}", color: "#e8c547" },
  };
  const icon = known[extension] ?? (name === "dockerfile" ? { label: "◈", color: "#2496ed" } : { label: "·", color: "#9da5b4" });
  return <span className="workspace-file-icon" style={{ color: icon.color }} aria-hidden="true">{icon.label}</span>;
}

type WorkspaceFile = {
  readonly path: string;
  readonly content: string;
  readonly size: number;
};

type WorkspaceEditorTab = WorkspaceFile & {
  readonly savedContent: string;
  readonly status: "saved" | "dirty" | "saving" | "error";
  readonly revision: number;
  readonly error?: string;
};

type WorkspaceChange = {
  readonly paths: readonly string[];
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value;
}

export function WorkspacePanel() {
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
  const saveTimersRef = useRef(new Map<string, number>());
  const savesInFlightRef = useRef(new Map<string, Promise<boolean>>());
  const openingPathsRef = useRef(new Set<string>());
  const directoryRequestIdsRef = useRef(new Map<string, number>());

  useEffect(() => { tabsRef.current = tabs; }, [tabs]);
  useEffect(() => { activePathRef.current = activePath; }, [activePath]);

  function updateTab(path: string, update: (current: WorkspaceEditorTab) => WorkspaceEditorTab) {
    setTabs((current) => {
      const next = current.map((tab) => tab.path === path ? update(tab) : tab);
      tabsRef.current = next;
      return next;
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
    const existing = savesInFlightRef.current.get(path);
    if (existing && !await existing) return false;
    const tab = tabsRef.current.find((item) => item.path === path);
    if (!tab) return true;
    if (tab.status !== "dirty") return tab.status !== "error";

    const snapshot = tab;
    updateTab(path, (current) => current.revision === snapshot.revision
      ? { ...current, status: "saving", error: undefined }
      : current);
    const save = request<WorkspaceFile>(`/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path,
        content: snapshot.content,
        expectedContent: snapshot.savedContent,
      }),
    }).then((saved) => {
      updateTab(path, (current) => ({
        ...current,
        savedContent: saved.content,
        size: saved.size,
        status: current.revision === snapshot.revision ? "saved" : "dirty",
        error: undefined,
      }));
      return true;
    }).catch((cause: unknown) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      updateTab(path, (current) => ({ ...current, status: "error", error: message }));
      return false;
    }).finally(() => {
      savesInFlightRef.current.delete(path);
    });
    savesInFlightRef.current.set(path, save);
    return save;
  }

  async function openFile(path: string) {
    const existing = tabsRef.current.find((tab) => tab.path === path);
    if (existing) {
      setActivePath(path);
      return;
    }
    if (openingPathsRef.current.has(path)) return;
    openingPathsRef.current.add(path);
    setEditorError("");
    try {
      const file = await request<WorkspaceFile>(
        `/api/workspace/file?path=${encodeURIComponent(path)}`,
      );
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
    } catch (cause) {
      setEditorError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      openingPathsRef.current.delete(path);
    }
  }

  async function reloadFile(path: string) {
    try {
      const file = await request<WorkspaceFile>(
        `/api/workspace/file?path=${encodeURIComponent(path)}`,
      );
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

  async function closeTab(path: string) {
    let tab = tabsRef.current.find((item) => item.path === path);
    if (tab?.status === "dirty" && !await saveFile(path)) return;
    if (tab?.status === "saving") {
      const pendingSave = savesInFlightRef.current.get(path);
      if (pendingSave && !await pendingSave) return;
    }
    tab = tabsRef.current.find((item) => item.path === path);
    if (tab?.status === "dirty" && !await saveFile(path)) return;
    if (tab?.status === "error" && !window.confirm(`无法保存 ${path}。仍要关闭并丢弃未保存的修改吗？`)) return;
    const current = tabsRef.current;
    const index = current.findIndex((item) => item.path === path);
    const next = current.filter((item) => item.path !== path);
    tabsRef.current = next;
    setTabs(next);
    if (activePathRef.current === path) {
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

  useEffect(() => {
    void loadDirectory("");
    return () => {
      for (const timer of saveTimersRef.current.values()) window.clearTimeout(timer);
    };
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
      return <div className="workspace-tree__message" style={{ paddingLeft: 20 + depth * 14 }}>正在读取…</div>;
    }
    if (directoryErrors[path]) {
      return <div className="workspace-tree__message" role="alert" style={{ paddingLeft: 20 + depth * 14 }}>{directoryErrors[path]}</div>;
    }
    const entries = entriesByDirectory[path];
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
        {tabs.find((tab) => tab.path === entry.path)?.status === "dirty" && <i aria-label="未保存" />}
      </button>)}
      {visibleEntries.length === 0 && <div className="workspace-tree__message" style={{ paddingLeft: 21 + depth * 14 }}>没有匹配的文件</div>}
    </>;
  }

  const activeTab = tabs.find((tab) => tab.path === activePath) ?? null;
  const activeLines = activeTab?.content.split("\n") ?? [];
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

  return <section className="workspace-panel" aria-label="工作区文件">
    <aside className="workspace-tree" style={{ width: treeWidth }}>
      <div className="workspace-tree__heading">
        <span>资源管理器</span>
        <button type="button" title="刷新工作区" aria-label="刷新工作区" onClick={refreshWorkspaceTree}>
          <LuRefreshCw size={13} />
        </button>
      </div>
      <label className="workspace-tree__filter">
        <input value={treeFilter} onChange={(event) => setTreeFilter(event.target.value)} placeholder="筛选文件" aria-label="筛选文件" />
      </label>
      <div className="workspace-tree__list" aria-busy={loadingDirectories.has("")}>
        {renderDirectory("", 0)}
        {entriesByDirectory[""]?.length === 0 && <div className="workspace-tree__message">工作区为空</div>}
      </div>
    </aside>
    <div
      className="workspace-panel__resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整文件树宽度"
      onPointerDown={startTreeResize}
      onPointerMove={moveTreeResize}
      onPointerUp={stopTreeResize}
      onPointerCancel={stopTreeResize}
    />
    <main className="workspace-editor">
      {tabs.length > 0 && <div className="workspace-editor__tabs" role="tablist" aria-label="打开的文件">
        {tabs.map((tab) => <div className="workspace-editor__tab" data-active={activePath === tab.path} key={tab.path}>
          <button type="button" role="tab" aria-selected={activePath === tab.path} title={tab.path} onClick={() => setActivePath(tab.path)}>
            <WorkspaceFileIcon path={tab.path} /><span>{tab.path.split("/").at(-1)}</span>{tab.status === "dirty" && <i aria-label="未保存" />}
          </button>
          <button type="button" className="workspace-editor__close" aria-label={`关闭 ${tab.path}`} title="关闭" onClick={() => void closeTab(tab.path)}><LuX size={13} /></button>
        </div>)}
      </div>}
      {activeTab ? <>
        <div className="workspace-editor__toolbar">
          <span title={activeTab.path}>{activeTab.path}</span>
          <span className={`workspace-editor__save-state is-${activeTab.status}`}>
            {activeTab.status === "dirty" ? "未保存" : activeTab.status === "saving" ? "正在保存…" : activeTab.status === "error" ? "保存失败" : "已自动保存"}
          </span>
          <button type="button" title="立即保存" aria-label="立即保存" disabled={activeTab.status !== "dirty"} onClick={() => void saveFile(activeTab.path)}><LuSave size={13} /></button>
        </div>
        {activeTab.error && <div className="workspace-editor__error" role="alert">
          <span>{activeTab.error}</span>
          <button type="button" onClick={() => void reloadFile(activeTab.path)}>重新载入文件</button>
          <button type="button" onClick={() => updateTab(activeTab.path, (current) => ({ ...current, status: "dirty", error: undefined }))}>重试保存</button>
        </div>}
        <div className="workspace-editor__surface">
          <WorkspaceEditorBoundary
            key={`${activeTab.path}:${editorRetry}`}
            value={activeTab.content}
            onChange={(value) => editFile(activeTab.path, value)}
            onSave={() => void saveFile(activeTab.path)}
            onRetry={() => setEditorRetry((current) => current + 1)}
          >
            <Suspense fallback={<div className="workspace-editor__loading">正在加载代码编辑器…</div>}>
              <WorkspaceMonacoEditor
                path={activeTab.path}
                value={activeTab.content}
                onChange={(value) => editFile(activeTab.path, value)}
                onSave={() => void saveFile(activeTab.path)}
              />
            </Suspense>
          </WorkspaceEditorBoundary>
        </div>
      </> : <div className="workspace-editor__welcome">
        {editorError ? <><p role="alert">无法打开文件：{editorError}</p><button type="button" onClick={() => setEditorError("")}>关闭</button></> : <p>从资源管理器选择文件以开始编辑</p>}
      </div>}
      <footer className="workspace-editor__statusbar">
        <span>{activeTab ? `${activeLines.length} 行` : "工作区"}</span>
        <span>{activeTab ? `${activeTab.size.toLocaleString()} B` : "点击文件夹展开目录"}</span>
      </footer>
    </main>
  </section>;
}
