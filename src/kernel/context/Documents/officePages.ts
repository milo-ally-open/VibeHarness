import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import type { ImageAttachment } from "@vibeharness/sdk";
import {
  createOfficeDocumentCache,
  parseReamOfficeDocument,
  readReamOfficeMarkdown,
  validateZipSize,
  type OfficeDocumentCache,
} from "./officeDocument.js";
import { renderPdfBytes } from "../Pdf/pdfVisual.js";

const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
type Pages = { readonly images: readonly ImageAttachment[]; readonly omitted: readonly number[] };
const cache = new Map<string, Pages>();
let cacheBytes = 0;
const fontPromises = new Map<boolean, Promise<Uint8Array>>();

function localFont(cjk: boolean): Promise<Uint8Array> {
  const cached = fontPromises.get(cjk);
  if (cached) return cached;
  const promise = (async () => {
    const windowsFonts = `${process.env.WINDIR ?? "C:/Windows"}/Fonts`;
    const regular = process.platform === "win32"
      ? [`${windowsFonts}/arial.ttf`]
      : process.platform === "darwin"
        ? ["/System/Library/Fonts/Supplemental/Arial.ttf", "/Library/Fonts/Arial.ttf"]
        : ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf"];
    const eastAsian = process.platform === "win32"
      ? [`${windowsFonts}/simhei.ttf`, `${windowsFonts}/Deng.ttf`, `${windowsFonts}/NotoSansSC-VF.ttf`]
      : process.platform === "darwin"
        ? ["/Library/Fonts/Arial Unicode.ttf", "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"]
        : ["/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"];
    const candidates = cjk ? [...eastAsian, ...regular] : regular;
    for (const file of candidates) {
      const bytes = await readFile(file).catch(() => undefined);
      if (bytes) return bytes;
    }
    throw new Error("No local preview font is available.");
  })();
  fontPromises.set(cjk, promise);
  return promise;
}

function size(pages: Pages): number { return pages.images.reduce((sum, image) => sum + image.data.length, 0); }

/** Convert locally on demand. No font or document is sent to a network service. */
export async function renderOfficePages(file: string, pages?: string, signal?: AbortSignal, maxImages = 8): Promise<Pages> {
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_SOURCE_BYTES) throw new RangeError("Office page preview is limited to 16 MiB files.");
  const bytes = await readFile(file, signal ? { signal } : undefined);
  return renderOfficePagesBytes(bytes, pages, signal, maxImages, createOfficeDocumentCache());
}

export async function renderOfficePagesBytes(
  bytes: Uint8Array,
  pages?: string,
  signal?: AbortSignal,
  maxImages = 8,
  documentCache: OfficeDocumentCache = createOfficeDocumentCache(),
): Promise<Pages> {
  if (bytes.byteLength > MAX_SOURCE_BYTES) throw new RangeError("Office page preview is limited to 16 MiB files.");
  signal?.throwIfAborted();
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) validateZipSize(bytes, documentCache);
  const key = createHash("sha256").update(bytes).update(`\0${pages ?? ""}\0${maxImages}`).digest("hex");
  const cached = cache.get(key);
  if (cached) { cache.delete(key); cache.set(key, cached); return cached; }
  const document = await parseReamOfficeDocument(bytes, documentCache);
  const text = await readReamOfficeMarkdown(bytes, documentCache);
  const font = await localFont(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u.test(text));
  signal?.throwIfAborted();
  const pdf = await document.convert("pdf", {
    fontBytes: font,
    fontFetch: async () => { throw new Error("Network font fetching is disabled for previews."); },
  });
  signal?.throwIfAborted();
  const rendered = await renderPdfBytes(pdf, pages, signal, maxImages);
  const result: Pages = { images: rendered.images.map((image) => ({ ...image, label: image.label?.replace("PDF page", "Office page") ?? "Office page" })), omitted: rendered.omitted };
  const bytesUsed = size(result);
  if (bytesUsed <= MAX_CACHE_BYTES) {
    const previous = cache.get(key);
    if (previous) { cacheBytes -= size(previous); cache.delete(key); }
    while (cache.size && cacheBytes + bytesUsed > MAX_CACHE_BYTES) {
      const oldest = cache.keys().next().value!;
      cacheBytes -= size(cache.get(oldest)!); cache.delete(oldest);
    }
    cache.set(key, result); cacheBytes += bytesUsed;
  }
  return result;
}
