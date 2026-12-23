import { useCallback, useEffect, useRef, useState } from "react";
import { DocxEditor, LocaleProvider, type DocxEditorRef, useFonts } from "@docx-editor.dev/react";
import { packagedFonts } from "@docx-editor.dev/fonts";
import zhCN from "@docx-editor.dev/i18n/zh-CN";
import "@docx-editor.dev/react/styles.css";

export function WorkspaceWordEditor({ bytes, onSave, onPendingChange }: {
  readonly bytes: Uint8Array;
  readonly onSave: (bytes: Uint8Array) => void | Promise<void>;
  readonly onPendingChange: (pending: boolean) => void;
}) {
  const editorRef = useRef<DocxEditorRef>(null);
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const fonts = useFonts(packagedFonts());
  const persist = useCallback(async () => {
    try {
      const result = await editorRef.current?.save();
      if (!result) return;
      await onSave(new Uint8Array(result));
      pendingRef.current = false;
      onPendingChange(false);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [onSave, onPendingChange]);
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const schedule = useCallback(() => {
    pendingRef.current = true;
    onPendingChange(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void persist();
    }, 1000);
  }, [persist, onPendingChange]);
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    if (pendingRef.current) void persistRef.current();
  }, []);
  return <div className="workspace-word-editor">
    {error && <div className="workspace-editor__save-error" role="status">自动保存失败：{error}</div>}
    <LocaleProvider i18n={zhCN}>
    <DocxEditor
      ref={editorRef}
      document={bytes}
      fonts={fonts}
      locale="zh-CN"
      mode="edit"
      onChange={schedule}
      onSave={() => { void persist(); }}
    />
    </LocaleProvider>
  </div>;
}
