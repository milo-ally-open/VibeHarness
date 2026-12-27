import { LuCheck, LuShieldAlert } from "react-icons/lu";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { translate } from "../I18n/i18n.js";
import type { CommandRisk } from "@vibeharness/agent";

export type ApprovalPrompt = {
  readonly approvalId: string;
  readonly tool: string;
  readonly arguments: unknown;
  readonly sourceSessionId?: string;
  readonly sessionId?: string;
  readonly workspacePath?: string;
  readonly preview?: string;
  readonly risk?: CommandRisk;
  readonly remember?: { readonly kind: "command-exact" | "command-prefix"; readonly value: string };
};

export function ApprovalDialog({
  approval,
  workspaceLabel,
  queueCount,
  error,
  disabled = false,
  onDecide,
}: {
  readonly approval: ApprovalPrompt;
  readonly workspaceLabel: string;
  readonly queueCount: number;
  readonly error?: string;
  readonly disabled?: boolean;
  readonly onDecide: (approved: boolean, remember?: boolean) => void;
}) {
  const isChildRequest = Boolean(approval.sourceSessionId
    && approval.sessionId
    && approval.sourceSessionId !== approval.sessionId);
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [approval.approvalId]);
  const dialog = <div className="mc-sesssearch-backdrop mc-approval-dialog-backdrop" role="presentation">
    <section
      ref={dialogRef}
      className="mc-dialog mc-approval-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="mc-approval-dialog-title"
      aria-describedby="mc-approval-dialog-description"
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const buttons = [...(dialogRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first && last) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last && first) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div className="approval-title">
        <LuShieldAlert size={18} />
        <strong id="mc-approval-dialog-title">{translate("main.approvalRequired", { tool: approval.tool })}</strong>
      </div>
      <p id="mc-approval-dialog-description" className="mc-approval-dialog__scope">
        {translate(isChildRequest ? "approval.childWaiting" : "approval.agentWaiting")}
      </p>
      <p className="mc-approval-dialog__workspace">{translate("approval.workspace", { workspace: workspaceLabel })}</p>
      {approval.risk && <div className="approval-risk">
        <strong>{translate(approval.risk.level === "high" ? "main.highRisk" : "main.sensitive")}</strong>
        <span>{approval.risk.reasons.join("；")}</span>
      </div>}
      {approval.preview
        ? <ApprovalDiff content={approval.preview} />
        : <pre>{JSON.stringify(approval.arguments, null, 2)}</pre>}
      {error && <div className="approval-error" role="alert">{error}</div>}
      {queueCount > 1 && <p className="mc-approval-dialog__queue">{translate("approval.pendingQueue", { count: queueCount - 1 })}</p>}
      <div className="approval-actions">
        <button className="btn-quiet" disabled={disabled} onClick={() => onDecide(false)}>
          {translate("main.deny")}
        </button>
        {approval.remember && <button className="btn-quiet" disabled={disabled} onClick={() => onDecide(true, true)}>
          {translate("main.rememberCommand")}
        </button>}
        <button className="btn-primary" disabled={disabled} onClick={() => onDecide(true)}>
          <LuCheck size={14} />{translate("main.allowOnce")}
        </button>
      </div>
    </section>
  </div>;
  // Server-side rendering and static tests have no document to mount into.
  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}

function ApprovalDiff({ content }: { readonly content: string }) {
  const lines = content.split("\n");
  return <pre className="approval-diff">{lines.map((line, index) => (
    <span
      className={line.startsWith("+ ")
        ? "approval-diff__added"
        : line.startsWith("- ")
          ? "approval-diff__removed"
          : undefined}
      key={`diff-${index}`}
    >{line}{index < lines.length - 1 ? "\n" : ""}</span>
  ))}</pre>;
}
