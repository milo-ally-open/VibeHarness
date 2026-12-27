import { useState } from "react";
import { LuArchive, LuGitBranch } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import { GitConfirmDialog } from "./confirmDialog.js";

export type GitManageAction =
  | { action: "fetch" }
  | { action: "amend"; message: string; head: string }
  | { action: "stash-save"; message: string; includeUntracked: boolean }
  | { action: "stash-apply" | "stash-drop"; hash: string }
  | { action: "branch-rename"; name: string; newName: string }
  | { action: "branch-delete"; name: string };

type Branch = { name: string; current: boolean; upstream: string };
export type GitStashItem = { ref: string; hash: string; subject: string };
type Dialog = { kind: "save" } | { kind: "apply" | "drop"; stash: GitStashItem }
  | { kind: "rename" | "delete"; branch: Branch };

export function GitManagementPanel(props: {
  section: "branches" | "stashes";
  branches: readonly Branch[];
  stashes: readonly GitStashItem[];
  stashLoading: boolean;
  busy: boolean;
  hasChanges: boolean;
  hasTrackedChanges: boolean;
  onSwitch: (name: string) => void;
  onAction: (action: GitManageAction) => Promise<string | null>;
  onCreateBranch: () => void;
}) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [value, setValue] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(false);
  const [error, setError] = useState("");
  const open = (next: Dialog) => {
    setValue(next.kind === "rename" ? next.branch.name : "");
    setIncludeUntracked(false);
    setError("");
    setDialog(next);
  };
  const submit = async () => {
    if (!dialog || props.busy) return;
    let action: GitManageAction;
    switch (dialog.kind) {
      case "save": action = { action: "stash-save", message: value.trim(), includeUntracked }; break;
      case "apply": action = { action: "stash-apply", hash: dialog.stash.hash }; break;
      case "drop": action = { action: "stash-drop", hash: dialog.stash.hash }; break;
      case "rename": action = { action: "branch-rename", name: dialog.branch.name, newName: value.trim() }; break;
      case "delete": action = { action: "branch-delete", name: dialog.branch.name }; break;
    }
    const failure = await props.onAction(action);
    if (failure) setError(failure);
    else setDialog(null);
  };
  const title = dialog?.kind === "save" ? "git.saveStash" : dialog?.kind === "apply" ? "git.applyStash"
    : dialog?.kind === "drop" ? "git.dropStash" : dialog?.kind === "rename" ? "git.renameBranch" : "git.deleteBranch";
  return <section className="git-management">
    <header className="git-management__header">
      <div><h2>{translate(props.section === "branches" ? "git.localBranches" : "git.stashes")}</h2>
        <p>{translate(props.section === "branches" ? "git.branchHelp" : "git.stashHelp")}</p></div>
      {props.section === "branches"
        ? <button className="btn-primary" disabled={props.busy} onClick={props.onCreateBranch}>{translate("main.newBranch")}</button>
        : <button className="btn-primary" disabled={props.busy || !props.hasChanges} onClick={() => open({ kind: "save" })}>{translate("git.saveStash")}</button>}
    </header>
    {props.section === "branches" ? props.branches.map((branch) => <div className="git-management__row" key={branch.name}>
      <LuGitBranch size={17} />
      <div className="git-management__name"><strong>{branch.name}</strong>
        <small>{branch.current ? translate("main.currentBranch") : branch.upstream || translate("git.noUpstream")}</small></div>
      <div className="git-management__actions">
        {!branch.current && <button className="btn-quiet" disabled={props.busy} onClick={() => props.onSwitch(branch.name)}>{translate("git.switchBranch")}</button>}
        <button className="btn-quiet" disabled={props.busy} onClick={() => open({ kind: "rename", branch })}>{translate("git.renameBranch")}</button>
        <button className="btn-quiet git-force-push" disabled={props.busy || branch.current} onClick={() => open({ kind: "delete", branch })}>{translate("git.deleteBranch")}</button>
      </div>
    </div>) : props.stashLoading ? <p className="muted-note">{translate("git.loadingHistory")}</p>
      : !props.stashes.length ? <p className="muted-note">{translate("git.noStashes")}</p>
      : props.stashes.map((stash) => <div className="git-management__row" key={stash.hash}>
        <LuArchive size={17} /><div className="git-management__name"><strong>{stash.subject}</strong><small>{stash.ref}</small></div>
        <div className="git-management__actions">
          <button className="btn-quiet" disabled={props.busy} onClick={() => open({ kind: "apply", stash })}>{translate("git.applyStash")}</button>
          <button className="btn-quiet git-force-push" disabled={props.busy} onClick={() => open({ kind: "drop", stash })}>{translate("git.dropStash")}</button>
        </div>
      </div>)}
    {dialog && <GitConfirmDialog onClose={() => { if (!props.busy) setDialog(null); }}>
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <h2 id="git-confirm-title">{translate(title)}</h2>
        <p>{translate(dialog.kind === "save" ? "git.stashHelp" : dialog.kind === "apply" ? "git.applyStashHelp"
          : dialog.kind === "drop" ? "git.dropStashHelp" : dialog.kind === "delete" ? "git.deleteBranchHelp" : "git.renameBranchHelp")}</p>
        {dialog.kind === "save" && <>
          <input value={value} maxLength={500} onChange={(event) => setValue(event.target.value)} placeholder={translate("git.stashMessage")} />
          <label className="git-management__check"><input type="checkbox" checked={includeUntracked} onChange={(event) => setIncludeUntracked(event.target.checked)} />{translate("git.includeUntracked")}</label>
        </>}
        {dialog.kind === "rename" && <input autoFocus value={value} maxLength={200} onChange={(event) => setValue(event.target.value)} aria-label={translate("git.newBranchName")} />}
        {dialog.kind === "delete" && <code>{dialog.branch.name}</code>}
        {(dialog.kind === "apply" || dialog.kind === "drop") && <code>{dialog.stash.subject}</code>}
        {error && <p role="alert" className="git-error">{error}</p>}
        <div className="git-confirm-dialog__actions">
          <button type="button" className="btn-quiet" disabled={props.busy} onClick={() => setDialog(null)}>{translate("main.cancel")}</button>
          <button type="submit" className={dialog.kind === "drop" || dialog.kind === "delete" ? "btn-danger" : "btn-primary"}
            disabled={props.busy || (dialog.kind === "save" && !props.hasTrackedChanges && !includeUntracked)
              || (dialog.kind === "rename" && (!value.trim() || value.trim() === dialog.branch.name))}>{translate(title)}</button>
        </div>
      </form>
    </GitConfirmDialog>}
  </section>;
}
