import { useMemo, useState } from "react";
import { LuFileText, LuSearch, LuX } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import "./gitWorkspace.css";

type Change = { path: string; originalPath?: string; index: string; worktree: string; untracked: boolean };

function changeLabel(file: Change, staged: boolean): string {
  if (file.untracked) return translate("main.untracked");
  if (file.index === "U" || file.worktree === "U" || ["AA", "DD"].includes(file.index + file.worktree)) {
    return translate("git.conflict");
  }
  switch ((staged ? file.index : file.worktree).trim()) {
    case "A": return translate("git.added");
    case "D": return translate("git.deleted");
    case "R": return translate("git.renamed");
    case "C": return translate("git.copied");
    case "U": return translate("git.conflict");
    case "M": return translate("git.modified");
    default: return translate("main.changes");
  }
}

export function GitChangesPanel(props: {
  files: readonly Change[];
  selected: string;
  staged: boolean;
  busy: boolean;
  onSelect: (path: string, staged: boolean) => void;
  onStage: (path: string, stage: boolean) => void;
  onStageAll: () => void;
  onUnstageAll: () => void;
  onDiscard: (paths: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "staged" | "unstaged">("all");
  const groups = useMemo(() => ({
    staged: props.files.filter((file) => !file.untracked && Boolean(file.index.trim())),
    unstaged: props.files.filter((file) => file.untracked || Boolean(file.worktree.trim())),
  }), [props.files]);
  const matches = (file: Change) => file.path.toLowerCase().includes(query.trim().toLowerCase());
  return <section className="git-files git-changes-panel">
    <div className="git-files__heading"><h2>{translate("main.changedFiles")}</h2></div>
    <label className="git-search">
      <LuSearch size={15} />
      <input value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder={translate("git.searchFiles")} aria-label={translate("git.searchFiles")} />
      {query && <button type="button" onClick={() => setQuery("")} aria-label={translate("git.clearSearch")}><LuX size={14} /></button>}
    </label>
    <div className="git-change-filters" aria-label={translate("main.changes")}>
      {(["all", "staged", "unstaged"] as const).map((item) => <button type="button" key={item}
        aria-pressed={filter === item} onClick={() => setFilter(item)}>
        {translate(item === "all" ? "git.allChanges" : item === "staged" ? "toolCard.staged" : "toolCard.unstaged")}
      </button>)}
    </div>
    {!props.files.length && <p className="muted-note">{translate("main.cleanWorkspace")}</p>}
    {(["staged", "unstaged"] as const).filter((group) => filter === "all" || filter === group).map((group) => {
      const files = groups[group].filter(matches);
      if (!groups[group].length) return null;
      const staged = group === "staged";
      return <div className="git-change-group" key={group}>
        <div className="git-change-group__heading">
          <h3>{translate(staged ? "toolCard.staged" : "toolCard.unstaged")} · {files.length}</h3>
          <button type="button" className="git-file-action" disabled={props.busy} onClick={staged ? props.onUnstageAll : props.onStageAll}>
            {translate(staged ? "git.unstageAll" : "main.stageAll")}
          </button>
        </div>
        {files.map((file) => <div className="git-change-row" key={file.path}>
          <button type="button" className="git-change-row__select" data-active={props.selected === file.path && props.staged === staged}
            onClick={() => props.onSelect(file.path, staged)} title={file.path}>
            <LuFileText size={15} />
            <span><strong>{file.path.split(/[\\/]/).pop()}</strong><small>{file.originalPath ? `${file.originalPath} → ${file.path}` : file.path}</small></span>
            <em>{changeLabel(file, staged)}</em>
          </button>
          <div className="git-change-row__actions">
            <button type="button" className="git-file-action" disabled={props.busy} onClick={() => props.onStage(file.path, !staged)}>
              {translate(staged ? "git.unstage" : "main.stage")}
            </button>
            {!staged && <button type="button" className="git-file-action git-file-action--danger" disabled={props.busy}
              onClick={() => props.onDiscard([file.path])}>{translate("main.discard")}</button>}
          </div>
        </div>)}
      </div>;
    })}
    {props.files.length > 0 && !props.files.some(matches) && <p className="muted-note">{translate("git.noMatches")}</p>}
  </section>;
}
