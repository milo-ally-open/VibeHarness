import { useState } from "react";
import { LuGitCommitHorizontal, LuSearch } from "react-icons/lu";
import { formatDate, translate } from "../I18n/i18n.js";

type Commit = { hash: string; shortHash: string; author: string; timestamp: number; subject: string };

export function GitHistoryPanel({ commits, hasMore, loading, onOpen, onMore }: {
  commits: readonly Commit[];
  hasMore: boolean;
  loading: boolean;
  onOpen: (hash: string) => void;
  onMore: () => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = commits.filter((commit) =>
    [commit.subject, commit.author, commit.hash].some((value) => value.toLowerCase().includes(needle)));
  return <section className="git-history-panel">
    <label className="git-search">
      <LuSearch size={15} />
      <input value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder={translate("git.searchHistory")} aria-label={translate("git.searchHistory")} />
    </label>
    <div className="git-history-timeline">
      {!commits.length && <p className="muted-note">{translate("main.noCommits")}</p>}
      {!!commits.length && !visible.length && <p className="muted-note">{translate("git.noMatches")}</p>}
      {visible.map((commit) => <button type="button" className="git-history-entry" key={commit.hash}
        onClick={() => onOpen(commit.hash)}>
        <span className="git-history-entry__marker"><LuGitCommitHorizontal size={16} /></span>
        <span className="git-history-entry__body"><strong>{commit.subject}</strong>
          <small>{commit.author} · {formatDate(new Date(commit.timestamp * 1000), { dateStyle: "short", timeStyle: "short" })}</small>
        </span>
        <code>{commit.shortHash}</code>
      </button>)}
    </div>
    {hasMore && <button type="button" className="btn-quiet git-history-more" disabled={loading} onClick={onMore}>
      {translate(loading ? "git.loadingHistory" : "git.moreHistory")}
    </button>}
  </section>;
}
