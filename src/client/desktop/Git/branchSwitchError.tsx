import React from "react";
import { LuGitBranch } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";

export interface GitBranchFailure {
  readonly message: string;
  readonly code?: string;
}

export function isGitCheckoutConflict(error: string, code?: string): boolean {
  return code === "git_checkout_conflict"
    || /(?:would be overwritten by (?:checkout|switch)|please commit your changes or stash them before you switch branches)/i.test(error);
}

export function BranchSwitchErrorNotice({
  error,
  code,
  onOpenGit,
  className,
}: {
  error: string;
  code?: string;
  onOpenGit?: () => void;
  className?: string;
}) {
  const conflict = isGitCheckoutConflict(error, code);
  return (
    <div className={["git-branch-error", className].filter(Boolean).join(" ")} role="alert">
      <p className="git-branch-error__message">
        {translate(conflict ? "git.branchSwitchBlocked" : "git.branchSwitchFailed")}
      </p>
      {onOpenGit && <div className="git-branch-error__actions">
        <button className="git-branch-error__open" type="button" onClick={onOpenGit}>
          <LuGitBranch size={13} aria-hidden="true" />
          {translate("git.openWorkbench")}
        </button>
      </div>}
      <details className="git-branch-error__details">
        <summary>{translate("git.errorDetails")}</summary>
        <pre>{error}</pre>
      </details>
    </div>
  );
}
