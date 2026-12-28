import { LuShieldAlert } from "react-icons/lu";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { translate } from "../I18n/i18n.js";

export type FullAccessTarget =
  | { readonly kind: "parent" }
  | { readonly kind: "subagent"; readonly sessionId: string }
  | { readonly kind: "automation"; readonly title: string; readonly onConfirm: () => void };

export function FullAccessConfirmDialog({
  target,
  onCancel,
  onConfirm,
}: {
  readonly target: FullAccessTarget;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [target.kind, target.kind === "subagent" ? target.sessionId : ""]);

  const isSubagent = target.kind === "subagent";
  const isAutomation = target.kind === "automation";
  const dialog = <div
    className="mc-sesssearch-backdrop mc-approval-dialog-backdrop"
    role="presentation"
    onClick={(event) => {
      if (event.target === event.currentTarget) onCancel();
    }}
  >
    <section
      ref={dialogRef}
      className="mc-dialog mc-approval-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="mc-full-access-dialog-title"
      aria-describedby="mc-full-access-dialog-description"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
          return;
        }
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
        <strong id="mc-full-access-dialog-title">
          {translate(isAutomation ? "automation.fullAccessConfirmTitle" : isSubagent ? "main.subagentFullAccessConfirmTitle" : "main.fullAccessConfirmTitle")}
        </strong>
      </div>
      <p id="mc-full-access-dialog-description" className="mc-approval-dialog__scope">
        {translate(isAutomation ? "automation.fullAccessConfirmLead" : isSubagent ? "main.subagentFullAccessConfirmLead" : "main.fullAccessConfirmLead")}
        {isAutomation && <strong className="mc-full-access-confirm__target">{target.title}</strong>}
      </p>
      <div className="approval-risk">
        <strong>{translate("main.fullAccessConfirmRiskHeading")}</strong>
        <span>{translate(isAutomation ? "automation.fullAccessConfirmBody" : isSubagent ? "main.subagentFullAccessConfirmBody" : "main.fullAccessConfirmBody")}</span>
      </div>
      <div className="approval-actions">
        <button type="button" className="btn-quiet" onClick={onCancel}>
          {translate("main.cancel")}
        </button>
        <button type="button" className="btn-danger" onClick={onConfirm}>
          <LuShieldAlert size={14} />{translate("main.fullAccessConfirmButton")}
        </button>
      </div>
    </section>
  </div>;

  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}
