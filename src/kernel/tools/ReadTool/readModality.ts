import { extname } from "node:path";

export type ReadModality = "auto" | "text" | "image" | "both";
export type ResolvedReadModality = Exclude<ReadModality, "auto">;

export const READ_MODALITIES = ["auto", "text", "image", "both"] as const;
const VISUAL_DOCUMENTS = new Set([".pdf", ".docx", ".doc", ".pptx", ".ppt", ".odt", ".odp", ".xlsx", ".xls", ".xlsm", ".xlsb", ".ods"]);
const IMAGES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico", ".tif", ".tiff"]);
const VIDEOS = new Set([".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".mpeg", ".mpg"]);

/** Avoid resolving model capabilities for plain text reads. */
export function mayReadVisuals(path: string, mode?: ReadModality, includeImages?: boolean): boolean {
  if (mode === "image" || mode === "both") return true;
  if (mode === "text") return false;
  const extension = extname(path).toLowerCase();
  return IMAGES.has(extension) || VIDEOS.has(extension)
    || (includeImages !== false && VISUAL_DOCUMENTS.has(extension));
}

/** Auto keeps source and tabular text cheap, and adds visuals for media and documents. */
export function resolveReadModality(path: string, mode: ReadModality | undefined, vision: boolean, includeImages?: boolean): ResolvedReadModality {
  if (mode && mode !== "auto") {
    if (mode !== "text" && !vision) throw new Error('Image output requires a vision-capable model. Use modality="text".');
    return mode;
  }
  const extension = extname(path).toLowerCase();
  if (IMAGES.has(extension)) return vision ? "image" : "text";
  if (vision && includeImages !== false && (VISUAL_DOCUMENTS.has(extension) || VIDEOS.has(extension))) return "both";
  return "text";
}
