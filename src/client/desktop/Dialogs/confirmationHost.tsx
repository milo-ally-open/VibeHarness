import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { translate } from "../I18n/i18n.js";
import { currentConfirmation, finishConfirmation, subscribeConfirmations } from "./confirmation.js";
import "./confirmation.css";

export function ConfirmationHost() {
  const pending = useSyncExternalStore(subscribeConfirmations, currentConfirmation, () => null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!pending) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [pending]);
  if (!pending) return null;
  return createPortal(
    <div className="mc-confirm-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) finishConfirmation(false);
    }}>
      <section ref={panel} className="mc-confirm" role="alertdialog" aria-modal="true"
        aria-labelledby="mc-confirm-title" aria-describedby="mc-confirm-message"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finishConfirmation(false);
          } else if (event.key === "Tab") {
            const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
            const first = buttons[0], last = buttons[buttons.length - 1];
            if (event.shiftKey && document.activeElement === first && last) {
              event.preventDefault(); last.focus();
            } else if (!event.shiftKey && document.activeElement === last && first) {
              event.preventDefault(); first.focus();
            }
          }
        }}>
        <strong id="mc-confirm-title">{pending.title ?? translate("dialog.confirmTitle")}</strong>
        <p id="mc-confirm-message">{pending.message}</p>
        <div className="mc-confirm__actions">
          <button type="button" className="btn-quiet" onClick={() => finishConfirmation(false)}>{translate("main.cancel")}</button>
          <button type="button" className={pending.danger ? "btn-danger" : "btn-primary"}
            onClick={() => finishConfirmation(true)}>{translate("dialog.confirm")}</button>
        </div>
      </section>
    </div>, document.body,
  );
}
