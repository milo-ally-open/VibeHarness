import { useEffect } from "react";
import { createPortal } from "react-dom";
import { translate } from "../I18n/i18n.js";

export type ConfirmDialogState = {
  readonly eyebrow?: string;
  readonly title: string;
  readonly message: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly danger?: boolean;
  readonly onConfirm: () => void;
};

export function ConfirmDialog({
  dialog,
  onClose,
}: {
  readonly dialog: ConfirmDialogState | null;
  readonly onClose: () => void;
}) {
  useEffect(() => {
    if (!dialog) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [dialog, onClose]);

  if (!dialog) return null;

  return createPortal(
    <div
      className="git-confirm-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="git-confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="mc-confirm-title"
        aria-describedby="mc-confirm-message"
      >
        {dialog.eyebrow && <span className="inspector-eyebrow">{dialog.eyebrow}</span>}
        <h2 id="mc-confirm-title">{dialog.title}</h2>
        <p id="mc-confirm-message">{dialog.message}</p>
        <div className="git-confirm-dialog__actions">
          <button type="button" className="btn-quiet" onClick={onClose}>
            {dialog.cancelLabel ?? translate("confirm.cancel")}
          </button>
          <button
            type="button"
            className={dialog.danger ? "btn-danger" : "btn-primary"}
            onClick={() => {
              onClose();
              dialog.onConfirm();
            }}
          >
            {dialog.confirmLabel ?? translate("confirm.ok")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
