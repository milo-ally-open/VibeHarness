import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { translate } from "../I18n/i18n.js";

export function WorkflowProfileDialog({
  onClose,
  onCreate,
}: {
  readonly onClose: () => void;
  readonly onCreate: (name: string) => void;
}) {
  const [name, setName] = useState(translate("architecture.defaultName"));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    onCreate(trimmed);
  };

  return createPortal(
    <div
      className="git-confirm-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="git-confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mc-profile-dialog-title"
        onSubmit={submit}
      >
        <h2 id="mc-profile-dialog-title">{translate("architecture.newPrompt")}</h2>
        <input
          ref={inputRef}
          type="text"
          value={name}
          maxLength={100}
          aria-label={translate("architecture.newPrompt")}
          onChange={(event) => setName(event.target.value)}
          style={{
            width: "100%",
            marginTop: "10px",
            padding: "8px 10px",
            borderRadius: "8px",
            border: "1px solid var(--border)",
            background: "var(--surface-2)",
            color: "var(--text)",
            fontSize: "13px",
          }}
        />
        <div className="git-confirm-dialog__actions">
          <button type="button" className="btn-quiet" onClick={onClose}>
            {translate("confirm.cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={!name.trim()}>
            {translate("confirm.ok")}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
