// Keep this list aligned with the formats the embedded editor can actually open.
// Unsupported binary Office variants must never fall through to the text editor.
const SPREADSHEET_EXTENSIONS = new Set(["csv", "tsv", "xlsx", "xls", "xlsm", "xltx", "xlsb"]);
const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdown", "mkd", "mdx"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "ogg", "m4a", "flac"]);
// These extensions are supported by the lazily loaded Office Engine editor.
// Keep the list here so their binary bytes never fall through to Monaco or a
// non-editable media preview. Markdown stays on Milkdown for Typora-like editing.
const EXTENDED_DOCUMENT_EXTENSIONS = new Set([
  "html", "htm", "svg", "svgz",
  "mmd", "mermaid", "puml", "plantuml", "gv", "graphviz",
  "docm", "dot", "dotm", "dotx", "rtf", "odt", "ott", "fodt",
  "ods", "fods", "ppt", "pptm", "ppsx", "ppsm", "potx", "pps", "pot", "potm",
  "odp", "otp", "fodp", "xlt", "xltm", "xla", "xlam",
  "pages", "key", "numbers", "vsdx", "vsdm", "eml", "emlx", "msg", "oft",
]);

export type WorkspaceFileKind = "spreadsheet" | "word" | "slides" | "legacy-word" | "legacy-office" | "markdown" | "image" | "video" | "audio" | "pdf" | "text";

export function workspaceFileKind(path: string): WorkspaceFileKind {
  if (path.toLowerCase().endsWith(".csv.gz")) return "legacy-office";
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  if (SPREADSHEET_EXTENSIONS.has(extension)) return "spreadsheet";
  if (extension === "docx") return "word";
  if (extension === "doc") return "legacy-word";
  if (extension === "pptx") return "slides";
  if (EXTENDED_DOCUMENT_EXTENSIONS.has(extension)) return "legacy-office";
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (extension === "pdf") return "pdf";
  return "text";
}

export function isBinaryWorkspaceKind(kind: WorkspaceFileKind): boolean {
  return kind === "spreadsheet" || kind === "word" || kind === "slides" || kind === "legacy-word" || kind === "legacy-office" || kind === "image" || kind === "video" || kind === "audio" || kind === "pdf";
}

export function convertedWorkspaceBinaryPath(path: string): string | null {
  if (path.toLowerCase().endsWith(".csv.gz")) return `${path.slice(0, -".csv.gz".length)}.xlsx`;
  const extension = path.split(".").at(-1)?.toLowerCase();
  const targetExtension = ["xls", "xlsb", "xlsm", "xlt", "xltx", "fods", "ods"].includes(extension ?? "") ? "xlsx"
    : ["doc", "dot", "rtf", "odt", "ott", "fodt"].includes(extension ?? "") ? "docx"
    : ["ppt", "pps", "pot", "odp", "otp", "fodp"].includes(extension ?? "") ? "pptx"
        : null;
  return targetExtension ? `${path.slice(0, path.lastIndexOf("."))}.${targetExtension}` : null;
}
