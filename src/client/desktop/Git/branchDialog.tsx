import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LuCheck, LuGitBranch, LuLoaderCircle } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import { BranchSwitchErrorNotice, type GitBranchFailure } from "./branchSwitchError.js";
import "./branchDialog.css";

export function BranchDialog({ branches, error, onClose, onChange }: {
  readonly branches: readonly { readonly name: string; readonly current: boolean; readonly upstream: string }[];
  readonly error?: GitBranchFailure | null;
  readonly onClose: () => void;
  readonly onChange: (action: "create" | "switch", name: string) => Promise<boolean>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<"create" | "switch" | null>(null);
  const [requestError, setRequestError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  const change = async (action: "create" | "switch", target: string) => {
    if (pending) return;
    setPending(target);
    setFailed(null);
    setRequestError("");
    try {
      if (await onChange(action, target)) onClose();
      else setFailed(action);
    } catch (cause) {
      setRequestError(cause instanceof Error ? cause.message : String(cause));
      setFailed(action);
    } finally {
      setPending(null);
    }
  };
  const failureDetail: GitBranchFailure | null = requestError ? { message: requestError } : error ?? null;
  const filtered = branches.filter((branch) => branch.name.toLowerCase().includes(query.trim().toLowerCase()));
  return createPortal(<dialog ref={dialog} className="git-branch-dialog" aria-labelledby="git-branch-dialog-title"
    onCancel={(event) => { event.preventDefault(); if (!pending) onClose(); }}>
    <h2 id="git-branch-dialog-title">{translate("main.currentBranch")}</h2>
    <input autoFocus aria-label={translate("git.searchBranches")} placeholder={translate("git.searchBranches")} value={query} onChange={(event) => setQuery(event.target.value)} />
    <div className="git-branch-dialog__list" role="listbox" aria-label={translate("git.branchesAria")}>
      {filtered.map((branch) => <button key={branch.name} type="button" role="option" aria-selected={branch.current}
        disabled={pending !== null} onClick={() => branch.current ? onClose() : void change("switch", branch.name)}>
        {pending === branch.name ? <LuLoaderCircle size={14} className="git-branch-dialog__spin" /> : <LuGitBranch size={14} />}
        <span>{branch.name}</span>{branch.upstream && <small>{branch.upstream}</small>}{branch.current && <LuCheck size={14} />}
      </button>)}
    </div>
    <form onSubmit={(event) => { event.preventDefault(); if (name.trim()) void change("create", name.trim()); }}>
      <input aria-label={translate("main.newBranch")} placeholder={translate("main.newBranch")} value={name}
        onChange={(event) => setName(event.target.value)} />
      <button type="submit" className="btn-primary" disabled={!name.trim() || pending !== null}>{translate("main.newBranch")}</button>
    </form>
    {failed && (failed === "switch" && failureDetail
      ? <BranchSwitchErrorNotice className="git-error" error={failureDetail.message} code={failureDetail.code} />
      : <div role="alert" className="git-branch-error git-error">
        <p className="git-branch-error__message">{translate("git.operationFailed")}</p>
        {failureDetail && <details className="git-branch-error__details">
          <summary>{translate("git.errorDetails")}</summary><pre>{failureDetail.message}</pre>
        </details>}
      </div>)}
    <button type="button" className="btn-quiet" disabled={pending !== null} onClick={onClose}>{translate("confirm.cancel")}</button>
  </dialog>, document.body);
}
