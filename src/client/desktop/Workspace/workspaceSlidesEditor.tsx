import { useCallback, useEffect, useRef, useState } from "react";
import { PowerPointViewer, PptxI18nProvider, type PptxTranslate } from "pptx-react-viewer/no-i18next";
import { translationsZhCN } from "pptx-react-viewer/i18n/zh-CN";
import "pptx-react-viewer/styles";
import { convertedWorkspaceBinaryPath } from "./workspaceFileKind.js";

const translatePptx: PptxTranslate = (key, params) => {
  let value = translationsZhCN[key] ?? params?.defaultValue ?? null;
  if (value === null) return null;
  for (const [name, replacement] of Object.entries(params ?? {})) {
    if (name === "defaultValue" || replacement === undefined) continue;
    value = value.replaceAll(`{{${name}}}`, String(replacement));
  }
  return value;
};

export function WorkspaceSlidesEditor({ bytes, path, workspacePath, onSave }: {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly workspacePath: string;
  readonly onSave: (bytes: Uint8Array) => void | Promise<void>;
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
      setError(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  }, [onSave]);

  const schedule = useCallback((content: Uint8Array) => {
    pendingRef.current = content;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flush();
    }, 900);
  }, [flush]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  return <div className="workspace-slides-editor" data-office-theme="dark">
    {convertedPath && <div className="workspace-editor__conversion-note">编辑后将另存为同目录下的 {convertedPath.split(".").at(-1)?.toUpperCase()} 文件，原文件保留。</div>}
    {error && <div className="workspace-editor__save-error" role="status">自动保存失败：{error}</div>}
    <PptxI18nProvider locale="zh-CN" translate={translatePptx}>
      <PowerPointViewer
        content={bytes}
        fileName={path.split(/[\\/]/).at(-1)}
        filePath={`${workspacePath.replace(/[\\/]+$/, "")}/${path.replace(/^[\\/]+/, "")}`}
        canEdit
        defaultThemeKey="vermilionDark"
        onDirtyChange={(dirty) => { dirtyRef.current = dirty; }}
        onContentChange={schedule}
        onError={setError}
      />
    </PptxI18nProvider>
  </div>;
}
