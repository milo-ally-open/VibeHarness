import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { ImageAttachment } from "@vibeharness/sdk";
import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { unzipSync } from "fflate";
import { validateZipSize, type OfficeDocumentCache } from "./officeDocument.js";

const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 8;
const MAX_EDGE = 1280;
const MIME: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
};

/** Extract embedded raster images without treating a document as executable content. */
export async function readOfficeImages(file: string, signal?: AbortSignal, maxImages = MAX_IMAGES): Promise<{
  readonly images: readonly ImageAttachment[];
  readonly skipped: number;
}> {
  const info = await stat(file);
  if (info.size > MAX_DOCUMENT_BYTES) throw new RangeError("Office document exceeds the visual extraction limit.");
  const bytes = await readFile(file, signal ? { signal } : undefined);
  return readOfficeImagesBytes(bytes, signal, maxImages);
}

export async function readOfficeImagesBytes(bytes: Uint8Array, signal?: AbortSignal, maxImages = MAX_IMAGES,
  imageNames?: ReadonlySet<string>, cache?: OfficeDocumentCache): Promise<{
  readonly images: readonly ImageAttachment[];
  readonly skipped: number;
}> {
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new RangeError("Office document exceeds the visual extraction limit.");
  signal?.throwIfAborted();
  validateZipSize(bytes, cache);
  const entries: string[] = [];
  unzipSync(bytes, { filter(entry) {
    if (/^(?:(?:word|ppt|xl)\/media|Pictures)\/[^/]+$/i.test(entry.name)
      && (!imageNames || imageNames.has(entry.name))) entries.push(entry.name);
    return false;
  } });
  const supported = entries.filter((name) => MIME[extname(name).slice(1).toLowerCase()])
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const chosen = new Set(supported.slice(0, Math.max(0, Math.min(MAX_IMAGES, maxImages))));
  const extracted = unzipSync(bytes, { filter: (entry) => chosen.has(entry.name) && entry.originalSize <= MAX_IMAGE_BYTES });
  const images: ImageAttachment[] = [];
  let skipped = entries.length - Object.keys(extracted).length;
  let totalBytes = 0;
  for (const name of chosen) {
    signal?.throwIfAborted();
    const data = extracted[name];
    if (!data) continue;
    try {
      const image = await loadImage(Buffer.from(data));
      const mimeType = MIME[extname(name).slice(1).toLowerCase()]!;
      if (!Number.isFinite(image.width) || !Number.isFinite(image.height) || image.width <= 0 || image.height <= 0) {
        skipped += 1;
        continue;
      }
      let output: Buffer;
      let outputType: string;
      if (image.width <= MAX_EDGE && image.height <= MAX_EDGE && mimeType !== "image/gif" && data.length <= 1024 * 1024) {
        output = Buffer.from(data);
        outputType = mimeType;
      } else {
        const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
        const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
        const context = canvas.getContext("2d");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        output = canvas.toBuffer("image/jpeg", 82);
        outputType = "image/jpeg";
      }
      if (totalBytes + output.length > MAX_TOTAL_BYTES) {
        skipped += 1;
        continue;
      }
      totalBytes += output.length;
      images.push({ mimeType: outputType, data: output.toString("base64"), label: name });
    } catch {
      skipped += 1;
    }
  }
  return { images, skipped };
}
