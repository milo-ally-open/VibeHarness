import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import type { ImageAttachment } from "@vibeharness/sdk";
import { MAX_PDF_BYTES, parsePdfPageRange } from "./pdf.js";

const MAX_VISUAL_PAGES = 8;
const DEFAULT_VISUAL_PAGES = 4;
const MAX_EDGE = 1280;
const CACHE_BYTES = 16 * 1024 * 1024;
type RenderedPages = { readonly images: readonly ImageAttachment[]; readonly omitted: readonly number[] };
const cache = new Map<string, RenderedPages>();
let cacheBytes = 0;

function imageBytes(images: readonly ImageAttachment[]): number {
  return images.reduce((total, image) => total + image.data.length, 0);
}

/** Render actual PDF pages, including diagrams and scanned pages, for vision models. */
export async function renderPdfPages(file: string, pages?: string, signal?: AbortSignal): Promise<{
  readonly images: readonly ImageAttachment[];
  readonly omitted: readonly number[];
}> {
  const info = await stat(file);
  if (info.size > MAX_PDF_BYTES) throw new RangeError("PDF exceeds the visual rendering size limit.");
  signal?.throwIfAborted();
  const bytes = await readFile(file, signal ? { signal } : undefined);
  return renderPdfBytes(bytes, pages, signal);
}

/** Render a PDF already in memory, including locally converted Office documents. */
export async function renderPdfBytes(bytes: Uint8Array, pages?: string, signal?: AbortSignal, maxImages = MAX_VISUAL_PAGES): Promise<RenderedPages> {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new RangeError("PDF exceeds the visual rendering size limit.");
  signal?.throwIfAborted();
  const limit = Math.max(1, Math.min(MAX_VISUAL_PAGES, Math.floor(maxImages)));
  const key = createHash("sha256").update(bytes).update(`\0${pages ?? ""}\0${limit}`).digest("hex");
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs" as string) as typeof import("pdfjs-dist");
  const documentOptions = { data: new Uint8Array(bytes), enableXfa: false, isEvalSupported: false, useSystemFonts: true, verbosity: 0 };
  const task = pdfjs.getDocument(documentOptions);
  try {
    const document = await task.promise;
    const selected = parsePdfPageRange(pages, document.numPages).pages;
    const shown = selected.slice(0, Math.min(limit, pages ? MAX_VISUAL_PAGES : DEFAULT_VISUAL_PAGES));
    const omitted = selected.slice(shown.length);
    const images: ImageAttachment[] = [];
    for (const number of shown) {
      signal?.throwIfAborted();
      const page = await document.getPage(number);
      const original = page.getViewport({ scale: 1 });
      if (!Number.isFinite(original.width) || !Number.isFinite(original.height) || original.width <= 0 || original.height <= 0) {
        throw new RangeError("PDF page has invalid dimensions.");
      }
      const viewport = page.getViewport({ scale: Math.min(2, MAX_EDGE / Math.max(original.width, original.height)) });
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
      const context = canvas.getContext("2d");
      const rendering = page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: context as unknown as CanvasRenderingContext2D,
        viewport,
      });
      const abort = () => rendering.cancel();
      signal?.addEventListener("abort", abort, { once: true });
      try { await rendering.promise; }
      finally { signal?.removeEventListener("abort", abort); page.cleanup(); }
      signal?.throwIfAborted();
      images.push({ mimeType: "image/jpeg", data: canvas.toBuffer("image/jpeg", 82).toString("base64"), label: `PDF page ${number}` });
    }
    const size = imageBytes(images);
    if (size <= CACHE_BYTES) {
      const previous = cache.get(key);
      if (previous) {
        cacheBytes -= imageBytes(previous.images);
        cache.delete(key);
      }
      while (cache.size && cacheBytes + size > CACHE_BYTES) {
        const oldest = cache.keys().next().value as string;
        cacheBytes -= imageBytes(cache.get(oldest)!.images);
        cache.delete(oldest);
      }
      cache.set(key, { images, omitted });
      cacheBytes += size;
    }
    return { images, omitted };
  } finally {
    await task.destroy();
  }
}
