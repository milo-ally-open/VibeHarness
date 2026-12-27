import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SpreadsheetEditor, type EditorHandle } from "@christophervr/xlsx-react-viewer";
import { csvToTsv, tsvToCsv } from "./workspaceSpreadsheetFormat.js";
import { convertXlsbToXlsx } from "./workspaceXlsbConversion.js";
import { intlLocale, translate } from "../I18n/i18n.js";

export function WorkspaceSpreadsheetEditor({ bytes, path, onSave, onPendingChange }: {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly onSave: (bytes: Uint8Array) => void | Promise<void>;
  readonly onPendingChange: (pending: boolean) => void;
}) {
  const viewerRef = useRef<EditorHandle>(null);
  const timerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const extension = path.split(".").at(-1)?.toLowerCase();
  const isTsv = extension === "tsv";
  const isXlsb = extension === "xlsb";
  const outputFormat = extension === "csv" || isTsv ? "csv" : "xlsx";
  const [prepared, setPrepared] = useState<{ readonly source: Uint8Array; readonly bytes: Uint8Array } | null>(null);
  const [conversionError, setConversionError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    setPrepared(null);
    setConversionError(null);
    const prepare = isXlsb ? convertXlsbToXlsx(bytes) : Promise.resolve(isTsv ? tsvToCsv(bytes) : bytes);
    void prepare.then((converted) => {
      if (!disposed) setPrepared({ source: bytes, bytes: converted });
    }).catch((cause: unknown) => {
      if (!disposed) setConversionError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { disposed = true; };
  }, [bytes, isTsv, isXlsb]);
  const editorBytes = prepared?.source === bytes ? prepared.bytes : null;
  const storage = useMemo(() => ({ save: async (next: Uint8Array) => { await onSave(isTsv ? csvToTsv(next) : next); } }), [onSave, isTsv]);
  const persist = useCallback(async () => {
    if (!viewerRef.current) return;
    try {
      const savedBytes = await viewerRef.current.saveBytes(outputFormat);
      await onSave(isTsv ? csvToTsv(savedBytes) : savedBytes);
      viewerRef.current?.markClean();
      setSaveError(null);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [onSave, outputFormat]);
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const schedule = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void persist();
    }, 900);
  }, [persist]);
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    if (dirtyRef.current) void persistRef.current();
  }, []);
  if (conversionError) return <div className="workspace-editor__format-notice" role="alert"><strong>{translate("office.xlsbFailed")}</strong><p>{conversionError}</p></div>;
  if (!editorBytes) return <div className="workspace-editor__loading">{translate("office.xlsbConverting")}</div>;
  return <div className="workspace-spreadsheet-editor">
    {saveError && <div className="workspace-editor__save-error" role="status">{translate("office.saveFailed", { error: saveError })}</div>}
    {(extension === "xls" || extension === "xlsm" || extension === "xltx" || extension === "fods" || isXlsb) && <div className="workspace-editor__conversion-note">{translate("office.xlsxSaved")}</div>}
    <SpreadsheetEditor
      ref={viewerRef}
      bytes={editorBytes}
      fileName={isTsv ? path.replace(/\.tsv$/i, ".csv").split(/[\\/]/).at(-1) : isXlsb ? path.replace(/\.xlsb$/i, ".xlsx").split(/[\\/]/).at(-1) : path.split(/[\\/]/).at(-1)}
      locale={intlLocale() === "zh-CN" ? "zh-CN" : "en"}
      theme="dark"
      storage={storage}
      onWorkbookChange={() => { if (dirtyRef.current) schedule(); }}
      onDirtyChange={(dirty) => {
        dirtyRef.current = dirty;
        onPendingChange(dirty);
        if (dirty) schedule();
      }}
      onError={(error) => console.error("Spreadsheet editor failed", error)}
    />
  </div>;
}
