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

function fileLanguage(path: string): string {
  const name = path.split("/").at(-1)?.toLowerCase() ?? "";
  const extension = name.includes(".") ? name.split(".").at(-1) ?? "" : "";
  if (["ts", "tsx", "mts", "cts"].includes(extension)) return "typescript";
  if (["js", "jsx", "mjs", "cjs"].includes(extension)) return "javascript";
  if (["json", "jsonc"].includes(extension)) return "json";
  if (["md", "mdx"].includes(extension)) return "markdown";
  if (["html", "htm", "xml", "svg"].includes(extension)) return "html";
  if (["css", "scss", "less"].includes(extension)) return "css";
  if (["yml", "yaml"].includes(extension)) return "yaml";
  if (extension === "py") return "python";
  if (["sh", "bash", "zsh"].includes(extension)) return "shell";
  if (["c", "h"].includes(extension)) return "cpp";
  if (["cpp", "cc", "cxx", "hpp"].includes(extension)) return "cpp";
  if (extension === "rs") return "rust";
  if (extension === "go") return "go";
  if (extension === "sql") return "sql";
  if (extension === "toml") return "ini";
  if (extension === "java") return "java";
  if (["kt", "kts"].includes(extension)) return "kotlin";
  if (extension === "php") return "php";
  if (extension === "rb") return "ruby";
  if (extension === "lua") return "lua";
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "dockerfile";
  return "plaintext";
}

export function WorkspaceMonacoEditor({
  path,
  value,
  onChange,
  onSave,
}: {
  readonly path: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSave: () => void;
}) {
  const modelPath = monaco.Uri.from({ scheme: "file", path: `/${path}` }).toString();
  return <Editor
    height="100%"
    path={modelPath}
    language={fileLanguage(path)}
    value={value}
    theme="vibeharness-dark"
    beforeMount={(editorApi) => {
      editorApi.editor.defineTheme("vibeharness-dark", {
        base: "vs-dark",
        inherit: true,
        rules: [],
        colors: {
          "editor.background": "#10121600",
          "editor.foreground": "#d8dee9",
          "editorLineNumber.foreground": "#737b89",
          "editorLineNumber.activeForeground": "#d6dae2",
          "editor.selectionBackground": "#365b8a80",
          "editor.lineHighlightBackground": "#ffffff08",
        },
      });
    }}
    onChange={(nextValue) => onChange(nextValue ?? "")}
    onMount={(editorInstance, editorApi) => {
      editorInstance.addCommand(editorApi.KeyMod.CtrlCmd | editorApi.KeyCode.KeyS, onSave);
    }}
    options={{
      automaticLayout: true,
      minimap: { enabled: false },
      fontFamily: "var(--font-mono), Consolas, monospace",
      fontSize: 12,
      lineHeight: 20,
      tabSize: 2,
      insertSpaces: true,
      scrollBeyondLastLine: false,
      renderLineHighlight: "line",
      wordWrap: "off",
      padding: { top: 10, bottom: 14 },
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: true, indentation: true },
      stickyScroll: { enabled: true },
      smoothScrolling: true,
    }}
  />;
}
