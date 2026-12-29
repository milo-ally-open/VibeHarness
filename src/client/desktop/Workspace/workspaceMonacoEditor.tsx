import { useEffect, useRef, useState } from "react";
import Editor, { loader } from "@monaco-editor/react";
// Monaco's public entry registers every language; the internal API keeps this workspace bundle lean.
// @ts-expect-error The ESM API entry has runtime code but no public package type export.
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker.js?worker";
import cssWorker from "monaco-editor/esm/vs/language/css/css.worker.js?worker";
import htmlWorker from "monaco-editor/esm/vs/language/html/html.worker.js?worker";
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker.js?worker";
import "monaco-editor/esm/vs/language/json/monaco.contribution.js";
import "monaco-editor/esm/vs/language/css/monaco.contribution.js";
import "monaco-editor/esm/vs/language/html/monaco.contribution.js";
import "monaco-editor/esm/vs/language/typescript/monaco.contribution.js";
// The slim editor API imports CodeLensContribution but does not register its
// cache service. Register the singleton before any standalone editor is made.
import "monaco-editor/esm/vs/editor/contrib/codelens/browser/codeLensCache.js";
import "monaco-editor/esm/vs/languages/definitions/css/register.js";
import "monaco-editor/esm/vs/languages/definitions/cpp/register.js";
import "monaco-editor/esm/vs/languages/definitions/dockerfile/register.js";
import "monaco-editor/esm/vs/languages/definitions/go/register.js";
import "monaco-editor/esm/vs/languages/definitions/html/register.js";
import "monaco-editor/esm/vs/languages/definitions/ini/register.js";
import "monaco-editor/esm/vs/languages/definitions/java/register.js";
import "monaco-editor/esm/vs/languages/definitions/javascript/register.js";
import "monaco-editor/esm/vs/languages/definitions/kotlin/register.js";
import "monaco-editor/esm/vs/languages/definitions/lua/register.js";
import "monaco-editor/esm/vs/languages/definitions/markdown/register.js";
import "monaco-editor/esm/vs/languages/definitions/php/register.js";
import "monaco-editor/esm/vs/languages/definitions/python/register.js";
import "monaco-editor/esm/vs/languages/definitions/ruby/register.js";
import "monaco-editor/esm/vs/languages/definitions/rust/register.js";
import "monaco-editor/esm/vs/languages/definitions/shell/register.js";
import "monaco-editor/esm/vs/languages/definitions/sql/register.js";
import "monaco-editor/esm/vs/languages/definitions/typescript/register.js";
import "monaco-editor/esm/vs/languages/definitions/yaml/register.js";
import {
  defineMonacoThemes,
  fileLanguage,
  resolveMonacoThemeName,
  type MonacoThemeName,
} from "./monacoShared.js";

loader.config({ monaco });
globalThis.MonacoEnvironment = {
  getWorker(_workerId, label) {
    if (label === "json") return new jsonWorker();
    if (["css", "scss", "less"].includes(label)) return new cssWorker();
    if (["html", "handlebars", "razor"].includes(label)) return new htmlWorker();
    if (["typescript", "javascript"].includes(label)) return new tsWorker();
    return new editorWorker();
  },
};

export function WorkspaceMonacoEditor({
  path,
  value,
  onChange,
  onSave,
  initialViewPosition,
  onViewPositionChange,
}: {
  readonly path: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSave: () => void;
  readonly initialViewPosition?: {
    readonly scrollTop: number;
    readonly lineNumber?: number;
    readonly column?: number;
  } | null;
  readonly onViewPositionChange?: (path: string, position: {
    readonly scrollTop: number;
    readonly lineNumber?: number;
    readonly column?: number;
  }) => void;
}) {
  const [monacoTheme, setMonacoTheme] = useState<MonacoThemeName>(resolveMonacoThemeName);
  const editorRef = useRef<Parameters<NonNullable<React.ComponentProps<typeof Editor>["onMount"]>>[0] | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;
  const onViewPositionChangeRef = useRef(onViewPositionChange);
  onViewPositionChangeRef.current = onViewPositionChange;
  const initialViewPositionRef = useRef(initialViewPosition);
  initialViewPositionRef.current = initialViewPosition;
  const modelPath = monaco.Uri.from({ scheme: "file", path: `/${path}` }).toString();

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

  const applyViewPosition = (
    editorInstance: NonNullable<typeof editorRef.current>,
    position: typeof initialViewPosition,
  ) => {
    if (!position) return;
    if (position.lineNumber !== undefined) {
      editorInstance.setPosition({
        lineNumber: position.lineNumber,
        column: position.column ?? 1,
      });
    }
    if (position.scrollTop > 0) {
      editorInstance.setScrollTop(position.scrollTop);
    }
  };

  useEffect(() => {
    const editorInstance = editorRef.current;
    if (!editorInstance) return;
    const timer = window.requestAnimationFrame(() => {
      if (pathRef.current === path) applyViewPosition(editorInstance, initialViewPositionRef.current);
    });
    return () => window.cancelAnimationFrame(timer);
  }, [path]);

  return <Editor
    height="100%"
    path={modelPath}
    language={fileLanguage(path)}
    value={value}
    theme={monacoTheme}
    beforeMount={(editorApi) => {
      defineMonacoThemes(editorApi as Parameters<typeof defineMonacoThemes>[0]);
    }}
    onChange={(nextValue) => onChange(nextValue ?? "")}
    onMount={(editorInstance, editorApi) => {
      editorRef.current = editorInstance;
      editorInstance.addCommand(editorApi.KeyMod.CtrlCmd | editorApi.KeyCode.KeyS, onSave);
      applyViewPosition(editorInstance, initialViewPositionRef.current);
      const emit = () => {
        const position = editorInstance.getPosition();
        onViewPositionChangeRef.current?.(pathRef.current, {
          scrollTop: editorInstance.getScrollTop(),
          ...(position ? { lineNumber: position.lineNumber, column: position.column } : {}),
        });
      };
      editorInstance.onDidScrollChange(emit);
      editorInstance.onDidChangeCursorPosition(emit);
    }}
    options={{
      automaticLayout: true,
      minimap: { enabled: false },
      overviewRulerBorder: false,
      fontFamily: "var(--font-mono), Consolas, monospace",
      fontSize: 12,
      lineHeight: 20,
      tabSize: 2,
      insertSpaces: true,
      scrollBeyondLastLine: false,
      renderLineHighlight: "line",
      wordWrap: "off",
      padding: { top: 10, bottom: 16 },
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: true, indentation: true },
      stickyScroll: { enabled: true, maxLineCount: 4 },
      smoothScrolling: true,
    }}
  />;
}
