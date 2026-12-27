import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function GitConfirmDialog({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  return createPortal(<dialog ref={dialog} className="git-confirm-dialog" aria-labelledby="git-confirm-title"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    {children}
  </dialog>, document.body);
}
