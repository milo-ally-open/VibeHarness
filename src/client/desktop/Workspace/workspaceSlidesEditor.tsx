import { useCallback, useEffect, useRef, useState } from "react";
import { PowerPointViewer, PptxI18nProvider, type PptxTranslate } from "pptx-react-viewer/no-i18next";
import { translationsEn } from "pptx-react-viewer/i18n";
import { translationsJa } from "pptx-react-viewer/i18n/ja";
import { translationsKo } from "pptx-react-viewer/i18n/ko";
import { translationsZhCN } from "pptx-react-viewer/i18n/zh-CN";
import "pptx-react-viewer/styles";
import { convertedWorkspaceBinaryPath } from "./workspaceFileKind.js";
import { translate } from "../I18n/i18n.js";
import { intlLocale } from "../I18n/i18n.js";

const pptxTranslations: Record<string, Record<string, string>> = {
  "zh-CN": translationsZhCN,
  ja: translationsJa,
  en: translationsEn,
  ko: translationsKo,
};

const translatePptx: PptxTranslate = (key, params) => {
  let value = pptxTranslations[intlLocale()]?.[key] ?? translationsEn[key] ?? params?.defaultValue ?? null;
  if (value === null) return null;
  for (const [name, replacement] of Object.entries(params ?? {})) {
    if (name === "defaultValue" || replacement === undefined) continue;
    value = value.replaceAll(`{{${name}}}`, String(replacement));
  }
  return value;
};

export function WorkspaceSlidesEditor({ bytes, path, workspacePath, onSave, onPendingChange }: {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly workspacePath: string;
  readonly onSave: (bytes: Uint8Array) => void | Promise<void>;
  readonly onPendingChange: (pending: boolean) => void;
}) {
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<Uint8Array | null>(null);
  const dirtyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const convertedPath = convertedWorkspaceBinaryPath(path);

  const flush = useCallback(async () => {
    const pending = pendingRef.current;
    if (!pending || !dirtyRef.current) return;
    pendingRef.current = null;
    try {
      await onSave(new Uint8Array(pending));
      onPendingChange(false);
      setError(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  }, [onSave, onPendingChange]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const schedule = useCallback((content: Uint8Array) => {
    onPendingChange(true);
    pendingRef.current = content;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flush();
    }, 900);
  }, [flush, onPendingChange]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    if (pendingRef.current && dirtyRef.current) void flushRef.current();
  }, []);

  return <div className="workspace-slides-editor" data-office-theme="dark">
    {convertedPath && <div className="workspace-editor__conversion-note">{translate("office.savedAs", { format: convertedPath.split(".").at(-1)?.toUpperCase() ?? "" })}</div>}
    {error && <div className="workspace-editor__save-error" role="status">{translate("office.saveFailed", { error })}</div>}
    <PptxI18nProvider locale={intlLocale()} translate={translatePptx}>
      <PowerPointViewer
        content={bytes}
        fileName={path.split(/[\\/]/).at(-1)}
        filePath={`${workspacePath.replace(/[\\/]+$/, "")}/${path.replace(/^[\\/]+/, "")}`}
        canEdit
        defaultThemeKey="vermilionDark"
        onDirtyChange={(dirty) => {
          dirtyRef.current = dirty;
          onPendingChange(dirty);
          if (!dirty && timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
            pendingRef.current = null;
          }
        }}
        onContentChange={schedule}
        onError={setError}
      />
    </PptxI18nProvider>
  </div>;
}
