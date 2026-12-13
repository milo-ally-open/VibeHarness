import { useEffect, useState } from "react";
import { LuChevronRight, LuFileText, LuFolder, LuRefreshCw } from "react-icons/lu";
import type { WorkspaceEntry } from "@vibeharness/agent";
import "./workspacePanel.css";

type WorkspacePreview = {
  path: string;
  content: string;
  size: number;
};

type WorkspaceChange = {
  readonly root: string;
  readonly paths: readonly string[];
  readonly git: boolean;
  readonly degraded: boolean;
};

async function request<T>(path: string): Promise<T> {
  const response = await fetch(path);
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value;
}

export function WorkspacePanel() {
  const [directory, setDirectory] = useState("");
  const [entries, setEntries] = useState<readonly WorkspaceEntry[]>([]);
  const [preview, setPreview] = useState<WorkspacePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function loadDirectory(path: string) {
    setLoading(true);
    setError("");
    try {
      const result = await request<{ entries: WorkspaceEntry[] }>(
        `/api/workspace/files?path=${encodeURIComponent(path)}`,
      );
      setDirectory(path);
      setEntries(result.entries);
      setPreview(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }

  async function openFile(path: string) {
    setError("");
    try {
      const result = await request<WorkspacePreview>(
        `/api/workspace/file?path=${encodeURIComponent(path)}`,
      );
      setPreview(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  useEffect(() => {
    void loadDirectory("");
  }, []);

  useEffect(() => {
    const refresh = (event: Event) => {
      const change = (event as CustomEvent<WorkspaceChange>).detail;
      if (!change?.paths.length) return;

      if (preview && change.paths.includes(preview.path)) {
        void request<WorkspacePreview>(
          `/api/workspace/file?path=${encodeURIComponent(preview.path)}`,
        ).then(setPreview).catch(() => setPreview(null));
      }

      const currentDirectory = directory.replace(/\\/g, "/");
      const directoryChanged = change.paths.some((path) => {
        const separator = path.lastIndexOf("/");
        const parent = separator < 0 ? "" : path.slice(0, separator);
        return parent === currentDirectory;
      });
      if (!directoryChanged) return;

      void request<{ entries: WorkspaceEntry[] }>(
        `/api/workspace/files?path=${encodeURIComponent(directory)}`,
      ).then(({ entries: nextEntries }) => {
        setEntries(nextEntries);
        setError("");
      }).catch((cause) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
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
  }, [directory, preview?.path]);

  const breadcrumbs = directory ? directory.split("/") : [];

  return (
    <div className="workspace-panel">
      <div className="workspace-panel__toolbar">
        {preview ? (
          <button
            type="button"
            className="workspace-panel__back"
            onClick={() => setPreview(null)}
          >
            <LuChevronRight size={14} className="workspace-panel__back-icon" />
            <span>{preview.path.split("/").at(-1)}</span>
          </button>
        ) : (
          <nav className="workspace-panel__crumbs" aria-label="工作区路径">
            <button type="button" onClick={() => void loadDirectory("")}>工作区</button>
            {breadcrumbs.map((segment, index) => {
              const path = breadcrumbs.slice(0, index + 1).join("/");
              return (
                <span className="workspace-panel__crumb" key={path}>
                  <LuChevronRight size={12} />
                  <button type="button" onClick={() => void loadDirectory(path)}>
                    {segment}
                  </button>
                </span>
              );
            })}
          </nav>
        )}
        <button
          type="button"
          className="workspace-panel__refresh"
          title="刷新工作区"
          aria-label="刷新工作区"
          onClick={() => preview ? void openFile(preview.path) : void loadDirectory(directory)}
        >
          <LuRefreshCw size={14} />
        </button>
      </div>

      {error && <div className="workspace-panel__error" role="alert">{error}</div>}

      {preview ? (
        <div className="workspace-panel__preview">
          <div className="workspace-panel__filemeta">
            <span>{preview.path}</span>
            <span>{preview.size.toLocaleString()} B</span>
          </div>
          <pre><code>{preview.content}</code></pre>
        </div>
      ) : (
        <div className="workspace-panel__list" aria-busy={loading}>
          {entries.map((entry) => (
            <button
              type="button"
              className="workspace-panel__entry"
              key={entry.path}
              onClick={() => entry.type === "directory"
                ? void loadDirectory(entry.path)
                : void openFile(entry.path)}
            >
              {entry.type === "directory"
                ? <LuFolder size={15} />
                : <LuFileText size={15} />}
              <span>{entry.name}</span>
              {entry.type === "directory" && <LuChevronRight size={13} />}
            </button>
          ))}
          {!loading && entries.length === 0 && !error && (
            <p className="workspace-panel__empty">此目录为空</p>
          )}
          {loading && <p className="workspace-panel__empty">正在读取…</p>}
        </div>
      )}
    </div>
  );
}
