import { useCallback, useEffect, useMemo, useRef } from "react";
import { SpreadsheetEditor, type EditorHandle } from "@christophervr/xlsx-react-viewer";
import { csvToTsv, tsvToCsv } from "./workspaceSpreadsheetFormat.js";

export function WorkspaceSpreadsheetEditor({ bytes, path, onSave }: {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly onSave: (bytes: Uint8Array) => void | Promise<void>;
}) {
  const viewerRef = useRef<EditorHandle>(null);
  const timerRef = useRef<number | null>(null);
  const extension = path.split(".").at(-1)?.toLowerCase();
  const isTsv = extension === "tsv";
  const outputFormat = extension === "csv" || isTsv ? "csv" : extension === "ods" || extension === "fods" ? "ods" : "xlsx";
  const editorBytes = useMemo(() => isTsv ? tsvToCsv(bytes) : bytes, [bytes, isTsv]);
  const storage = useMemo(() => ({ save: async (next: Uint8Array) => { await onSave(isTsv ? csvToTsv(next) : next); } }), [onSave, isTsv]);
  const persist = useCallback(async () => {
    if (!viewerRef.current) return;
    const savedBytes = await viewerRef.current.saveBytes(outputFormat);
    await onSave(isTsv ? csvToTsv(savedBytes) : savedBytes);
    viewerRef.current?.markClean();
  }, [onSave, outputFormat]);
  const schedule = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void persist();
    }, 900);
  }, [persist]);
  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);
  return <div className="workspace-spreadsheet-editor">
    {(extension === "xls" || extension === "fods") && <div className="workspace-editor__conversion-note">此格式编辑后会另存为同目录下的 {extension === "fods" ? "ODS" : "XLSX"} 文件，原文件保留。</div>}
    <SpreadsheetEditor
      ref={viewerRef}
      bytes={editorBytes}
      fileName={isTsv ? path.replace(/\.tsv$/i, ".csv").split(/[\\/]/).at(-1) : path.split(/[\\/]/).at(-1)}
      locale="zh-CN"
      theme="dark"
      storage={storage}
      onWorkbookChange={schedule}
      onDirtyChange={(dirty) => { if (dirty) schedule(); }}
      onError={(error) => console.error("Spreadsheet editor failed", error)}
    />
  </div>;
}
