import { extname } from "node:path";

const GUI_ASSET_MIME_TYPES: Readonly<Record<string, string>> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

export function guiAssetMimeType(path: string): string {
  return GUI_ASSET_MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}
