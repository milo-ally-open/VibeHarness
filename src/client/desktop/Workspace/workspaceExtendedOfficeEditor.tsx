import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createViewerController, DocViewer } from "@p10node/office-engine";
import { zhCn } from "@p10node/office-engine/locales/zh-cn";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { intlLocale, translate } from "../I18n/i18n.js";

async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist");
  // Let Vite construct the worker so Electron's bundled asset URL and module
  // loading policy are handled by its worker pipeline. A raw workerSrc URL
  // falls back to a dynamic import in PDF.js, which some Chromium shells reject.
  if (!pdfjs.GlobalWorkerOptions.workerPort) {
    pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();
  }
  return pdfjs;
}

export function WorkspaceExtendedOfficeEditor({ bytes, path, onSave, onPendingChange }: {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly onSave: (bytes: Uint8Array) => void | Promise<void>;
  readonly onPendingChange: (pending: boolean) => void;
}) {
  const controller = useMemo(() => createViewerController(), []);
  const timerRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const dirtyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const name = path.split(/[\\/]/).at(-1) ?? path;
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  const readOnly = ["pages", "key", "numbers", "vsdx", "vsdm", "eml", "emlx", "msg", "oft", "pdf"].includes(extension);
  const convertedExtension = path.toLowerCase().endsWith(".csv.gz") ? "xlsx"
    : ["ods", "fods", "xlt"].includes(extension) ? "xlsx"
    : ["dot", "rtf", "odt", "ott", "fodt"].includes(extension) ? "docx"
      : ["ppt", "pps", "pot", "odp", "otp", "fodp"].includes(extension) ? "pptx"
        : null;
  const preservesVariant = ["docm", "dotm", "dotx", "pptm", "ppsx", "ppsm", "potx", "potm", "xltm", "xla", "xlam"].includes(extension);

  const persist = useCallback(async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    let saved = false;
    try {
      await controller.save();
      saved = true;
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      savingRef.current = false;
      if (saved && dirtyRef.current && timerRef.current === null) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          void persist();
        }, 900);
      }
    }
  }, [controller]);
  const persistRef = useRef(persist);
  persistRef.current = persist;

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    if (dirtyRef.current && !readOnly) void persistRef.current();
  }, []);

  return <div className="workspace-extended-office-editor">
    {readOnly ? <div className="workspace-editor__conversion-note">{translate("office.readOnly")}</div>
      : convertedExtension ? <div className="workspace-editor__conversion-note">{translate("office.convertedAs", { format: convertedExtension.toUpperCase() })}</div>
        : preservesVariant ? <div className="workspace-editor__conversion-note">{translate("office.keepFormat")}</div> : null}
    {error && <div className="workspace-editor__save-error" role="status">{translate("office.saveFailed", { error })}</div>}
    <DocViewer
      src={bytes}
      name={name}
      controller={controller}
      theme="dark"
      locale={intlLocale()}
      strings={intlLocale() === "zh-CN" ? zhCn : undefined}
      pdfjs={loadPdfJs}
      editable={!readOnly}
      fileMenu={false}
      allowOpen={false}
      allowDownload={false}
      onDirtyChange={(dirty) => {
        dirtyRef.current = dirty;
        onPendingChange(dirty);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        if (!dirty) return;
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          void persist();
        }, 900);
      }}
      onSave={async (file) => {
        await onSave(new Uint8Array(await file.arrayBuffer()));
        onPendingChange(false);
        setError(null);
      }}
      onError={(cause) => setError(cause.message)}
    />
  </div>;
}
