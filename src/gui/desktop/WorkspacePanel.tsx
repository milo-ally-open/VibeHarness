import { useEffect, useState } from "react";
import { LuChevronRight, LuFileText, LuFolder, LuRefreshCw } from "react-icons/lu";
import type { WorkspaceEntry } from "@vibeharness/vibe-coder-agent";
import "./WorkspacePanel.css";

type WorkspacePreview = {
  path: string;
  content: string;
  size: number;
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
