import { useEffect, useRef, useState } from "react";
import Editor, { loader } from "@monaco-editor/react";
import { monaco } from "./workspaceMonacoRuntime.js";
import {
  defineMonacoThemes,
  fileLanguage,
  resolveMonacoThemeName,
  type MonacoThemeName,
} from "./monacoShared.js";

loader.config({ monaco });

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
