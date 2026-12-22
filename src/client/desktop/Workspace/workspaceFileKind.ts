// Keep this list aligned with the formats the embedded editor can actually open.
// Unsupported binary Office variants must never fall through to the text editor.
const SPREADSHEET_EXTENSIONS = new Set(["csv", "tsv", "xlsx", "xls", "xlsm", "xltx", "fods", "xlsb"]);
const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdown", "mkd"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "ogg", "m4a", "flac"]);

export type WorkspaceFileKind = "spreadsheet" | "word" | "slides" | "legacy-word" | "legacy-slides" | "legacy-office" | "markdown" | "image" | "video" | "audio" | "pdf" | "text";

export function workspaceFileKind(path: string): WorkspaceFileKind {
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  if (SPREADSHEET_EXTENSIONS.has(extension)) return "spreadsheet";
  if (extension === "docx") return "word";
  if (extension === "doc") return "legacy-word";
  if (extension === "pptx") return "slides";
  if (["ppt", "pptm", "ppsx", "potx"].includes(extension)) return "legacy-slides";
  if (["docm", "dot", "dotm", "dotx", "rtf", "odt", "ott", "fodt", "ods", "pps", "ppsm", "pot", "potm", "odp", "otp", "fodp", "xltm", "xla", "xlam", "pages", "key", "numbers", "vsdx", "vsdm"].includes(extension)) return "legacy-office";
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (extension === "pdf") return "pdf";
  return "text";
}

export function isBinaryWorkspaceKind(kind: WorkspaceFileKind): boolean {
  return kind === "spreadsheet" || kind === "word" || kind === "slides" || kind === "legacy-word" || kind === "legacy-slides" || kind === "legacy-office" || kind === "image" || kind === "video" || kind === "audio" || kind === "pdf";
}

export function convertedWorkspaceBinaryPath(path: string): string | null {
  const extension = path.split(".").at(-1)?.toLowerCase();
  const targetExtension = ["xls", "xlsb", "xlsm", "xltx", "fods", "ods", "xltm", "xla", "xlam"].includes(extension ?? "") ? "xlsx"
    : ["doc", "docm", "dot", "dotm", "dotx", "rtf", "odt", "ott", "fodt"].includes(extension ?? "") ? "docx"
    : ["ppt", "pptm", "ppsx", "ppsm", "pot", "potm", "potx", "odp", "otp", "fodp"].includes(extension ?? "") ? "pptx"
        : null;
  return targetExtension ? `${path.slice(0, path.lastIndexOf("."))}.${targetExtension}` : null;
}
