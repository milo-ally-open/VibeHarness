import { useEffect, useMemo, useRef, useState } from "react";
import { LuSearch } from "react-icons/lu";
import { filterQuickOpenFiles, splitQuickOpenPath } from "./quickOpen.js";
import { translate } from "../I18n/i18n.js";
import "./quickOpenDialog.css";

type QuickOpenDialogProps = {
  readonly open: boolean;
  readonly workspace?: string;
  readonly onClose: () => void;
  readonly onPick: (path: string) => void;
};

const quickOpenFilesCache = new Map<string, readonly string[]>();

async function loadFiles(workspace?: string): Promise<readonly string[]> {
  const cacheKey = workspace?.trim() || "__default__";
  const cached = quickOpenFilesCache.get(cacheKey);
  if (cached) return cached;
  const response = await fetch("/api/workspace/files?recursive=true", {
    headers: workspace ? { "x-vibeharness-workspace": workspace } : undefined,
  });
  const body = await response.json() as { files?: unknown; error?: string };
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  if (!Array.isArray(body.files) || !body.files.every((file) => typeof file === "string")) {
    throw new TypeError("Workspace file list is malformed.");
  }
  quickOpenFilesCache.set(cacheKey, body.files);
  return body.files;
}

export function QuickOpenDialog({ open, workspace, onClose, onPick }: QuickOpenDialogProps) {
  const [files, setFiles] = useState<readonly string[] | null>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const results = useMemo(() => filterQuickOpenFiles(files ?? [], query), [files, query]);

  useEffect(() => {
    const invalidate = () => {
      if (workspace?.trim()) quickOpenFilesCache.delete(workspace.trim());
      else quickOpenFilesCache.clear();
    };
    window.addEventListener("vibe-workspace-changed", invalidate);
    return () => window.removeEventListener("vibe-workspace-changed", invalidate);
  }, [workspace]);

  useEffect(() => {
    const cacheKey = workspace?.trim() || "__default__";
    quickOpenFilesCache.delete(cacheKey);
  }, [workspace]);

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const cacheKey = workspace?.trim() || "__default__";
    const cached = quickOpenFilesCache.get(cacheKey) ?? null;
    setQuery("");
    setIndex(0);
    setFiles(cached);
    setFailed(false);
    if (cached) return;
    void loadFiles(workspace).then((nextFiles) => {
      if (!disposed) setFiles(nextFiles);
    }).catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
    };
  }, [open, workspace]);

  useEffect(() => setIndex(0), [files, query]);

  useEffect(() => {
    const list = listRef.current;
    const active = list?.children[index] as HTMLElement | undefined;
    active?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!open) return null;
  const pick = (path: string) => {
    onClose();
    onPick(path);
  };

  return (
    <div
      className="mc-sesssearch-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="mc-dialog mc-quickopen"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mc-quickopen-title"
      >
        <span className="mc-dialog__title" id="mc-quickopen-title">{translate("quickOpen.title")}</span>
        <div className="mc-quickopen__search">
          <LuSearch size={14} aria-hidden="true" />
          <input
            autoFocus
            value={query}
            placeholder={translate("quickOpen.placeholder")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setIndex((current) => Math.min(current + 1, Math.max(results.length - 1, 0)));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setIndex((current) => Math.max(current - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                const target = results[index];
                if (target) pick(target);
              } else if (event.key === "Escape") {
                onClose();
              }
            }}
          />
        </div>
        {failed ? (
          <p className="mc-quickopen__empty">{translate("quickOpen.failed")}</p>
        ) : files === null ? (
          <p className="mc-quickopen__empty">{translate("quickOpen.loading")}</p>
        ) : results.length === 0 ? (
          <p className="mc-quickopen__empty">
            {translate(query.trim() ? "quickOpen.noMatch" : "quickOpen.empty")}
          </p>
        ) : (
          <ul className="mc-quickopen__list" ref={listRef}>
            {results.map((file, itemIndex) => {
              const { directory, name } = splitQuickOpenPath(file);
              return (
                <li key={file}>
                  <button
                    type="button"
                    className="mc-quickopen__item"
                    data-active={itemIndex === index}
                    onMouseEnter={() => setIndex(itemIndex)}
                    onClick={() => pick(file)}
                  >
                    <span className="mc-quickopen__icon" aria-hidden="true">{fileIcon(name)}</span>
                    {directory && <span className="mc-quickopen__dir">{directory}/</span>}
                    <span className="mc-quickopen__name">{name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function fileIcon(name: string): string {
  const extension = name.split(".").at(-1)?.toLowerCase();
  if (extension === "ts" || extension === "tsx") return "TS";
  if (extension === "js" || extension === "jsx") return "JS";
  if (extension === "json") return "{}";
  if (extension === "md") return "M";
  return "·";
}
