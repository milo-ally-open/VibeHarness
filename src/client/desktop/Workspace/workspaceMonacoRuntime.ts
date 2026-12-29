import "monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css";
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
// The slim API needs the CodeLens cache service registered before editor creation.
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

globalThis.MonacoEnvironment = {
  getWorker(_workerId, label) {
    if (label === "json") return new jsonWorker();
    if (["css", "scss", "less"].includes(label)) return new cssWorker();
    if (["html", "handlebars", "razor"].includes(label)) return new htmlWorker();
    if (["typescript", "javascript"].includes(label)) return new tsWorker();
    return new editorWorker();
  },
};

export { monaco };
