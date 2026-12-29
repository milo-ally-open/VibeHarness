export type MonacoThemeName = "vibeharness-dark" | "vibeharness-light";

export function fileLanguage(path: string): string {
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

export function resolveMonacoThemeName(): MonacoThemeName {
  return document.documentElement.dataset.theme === "light"
    ? "vibeharness-light"
    : "vibeharness-dark";
}

export function defineMonacoThemes(editorApi: {
  readonly editor: {
    defineTheme(themeName: string, themeData: Record<string, unknown>): void;
  };
}): void {
  editorApi.editor.defineTheme("vibeharness-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#11141a",
      "editorGutter.background": "#11141a",
      "editorStickyScroll.background": "#171b23",
      "editorStickyScrollHover.background": "#1f2530",
      "editorStickyScroll.border": "#2a3140",
      "editorOverviewRuler.border": "#00000000",
      "editorLineNumber.foreground": "#6f7786",
      "editorLineNumber.activeForeground": "#d6dae2",
      "editor.selectionBackground": "#365b8a80",
      "editor.lineHighlightBackground": "#ffffff09",
      "scrollbar.shadow": "#00000055",
      "scrollbarSlider.background": "#ffffff18",
      "scrollbarSlider.hoverBackground": "#ffffff2e",
      "scrollbarSlider.activeBackground": "#ffffff44",
    },
  });
  editorApi.editor.defineTheme("vibeharness-light", {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#ffffff",
      "editorGutter.background": "#ffffff",
      "editorStickyScroll.background": "#f6f8fa",
      "editorStickyScrollHover.background": "#eef2f6",
      "editorStickyScroll.border": "#d8dee4",
      "editorOverviewRuler.border": "#00000000",
      "scrollbarSlider.background": "#00000018",
      "scrollbarSlider.hoverBackground": "#0000002d",
      "scrollbarSlider.activeBackground": "#00000044",
    },
  });
}
