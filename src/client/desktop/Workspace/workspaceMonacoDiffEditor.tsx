import { useEffect, useRef, useState } from "react";
import { DiffEditor, loader } from "@monaco-editor/react";
// @ts-expect-error The ESM API entry has runtime code but no public package type export.
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import {
  defineMonacoThemes,
  fileLanguage,
  resolveMonacoThemeName,
  type MonacoThemeName,
} from "./monacoShared.js";

loader.config({ monaco });

export function WorkspaceMonacoDiffEditor({
  path,
  original,
  modified,
}: {
  readonly path: string;
  readonly original: string;
  readonly modified: string;
}) {
  const [monacoTheme, setMonacoTheme] = useState<MonacoThemeName>(resolveMonacoThemeName);
  const revealedPathRef = useRef<string>("");

  useEffect(() => {
    setMonacoTheme(resolveMonacoThemeName());
    const observer = new MutationObserver(() => {
      setMonacoTheme(resolveMonacoThemeName());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    revealedPathRef.current = "";
  }, [path, original, modified]);

  return <DiffEditor
    height="100%"
    language={fileLanguage(path)}
    original={original}
    modified={modified}
    originalModelPath={`diff-orig:///${path}`}
    modifiedModelPath={`diff-mod:///${path}`}
    keepCurrentOriginalModel={false}
    keepCurrentModifiedModel={false}
    theme={monacoTheme}
    beforeMount={(editorApi) => {
      defineMonacoThemes(editorApi as Parameters<typeof defineMonacoThemes>[0]);
    }}
    onMount={(diffEditor) => {
      const revealFirstChange = () => {
        if (revealedPathRef.current === path) return;
        const firstLine = diffEditor.getLineChanges()?.[0]?.modifiedStartLineNumber;
        if (firstLine && firstLine > 0) {
          revealedPathRef.current = path;
          diffEditor.getModifiedEditor().revealLineInCenter(firstLine);
        }
      };
      revealFirstChange();
      diffEditor.onDidUpdateDiff(revealFirstChange);
    }}
    options={{
      readOnly: true,
      renderSideBySide: false,
      enableSplitViewResizing: false,
      hideUnchangedRegions: {
        enabled: true,
        revealLineCount: 3,
        minimumLineCount: 6,
        contextLineCount: 3,
      },
      automaticLayout: true,
      minimap: { enabled: false },
      overviewRulerBorder: false,
      fontFamily: "var(--font-mono), Consolas, monospace",
      fontSize: 12,
      lineHeight: 20,
      scrollBeyondLastLine: false,
      renderOverviewRuler: false,
      padding: { top: 8, bottom: 16 },
    }}
  />;
}
