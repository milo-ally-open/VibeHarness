import { readFile } from "node:fs/promises";
import type { ImageAttachment } from "@vibeharness/sdk";
import type { ShrinkImageResult } from "../../platform/browserHost.js";
import { imageDimensions } from "./imageDimensions.js";

/** Bounded local fallback when no desktop image host is connected. */
export async function resizeImagePreview(file: string, bytes: Buffer | undefined, size: number,
  mime: ImageAttachment["mimeType"], maxEdge: number, maxBytes: number, signal?: AbortSignal,
): Promise<ShrinkImageResult | undefined> {
  if (size > 16 * 1024 * 1024) return undefined;
  signal?.throwIfAborted();
  const source = bytes ?? await readFile(file, signal ? { signal } : undefined);
  if (mime === "image/tiff") return resizeTiffPreview(source, maxEdge, maxBytes, signal);
  const dimensions = imageDimensions(source, mime);
  if (!dimensions || dimensions.width * dimensions.height > 40_000_000) return undefined;
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(source);
  signal?.throwIfAborted();
  const scale = Math.min(1, maxEdge / Math.max(dimensions.width, dimensions.height));
  const width = Math.max(1, Math.round(dimensions.width * scale));
  const height = Math.max(1, Math.round(dimensions.height * scale));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  let output = canvas.toBuffer("image/jpeg", 82);
  if (output.length > maxBytes) output = canvas.toBuffer("image/jpeg", 60);
  if (output.length > maxBytes) return undefined;
  return { ok: true, mimeType: "image/jpeg", data: output.toString("base64"), bytes: output.length,
    width, height, originalWidth: dimensions.width, originalHeight: dimensions.height };
}

async function resizeTiffPreview(source: Buffer, maxEdge: number, maxBytes: number, signal?: AbortSignal): Promise<ShrinkImageResult | undefined> {
  const { default: UTIF } = await import("utif");
  signal?.throwIfAborted();
  const ifds = UTIF.decode(source);
  const firstPage = ifds[0];
  if (!firstPage) return undefined;
  const width = firstPage.t256?.[0];
  const height = firstPage.t257?.[0];
  if (!width || !height || width * height > 40_000_000) return undefined;
  UTIF.decodeImage(source, firstPage);
  signal?.throwIfAborted();
  const rgba = UTIF.toRGBA8(firstPage);
  if (rgba.byteLength !== width * height * 4) return undefined;

  const { createCanvas, ImageData } = await import("@napi-rs/canvas");
  const sourceCanvas = createCanvas(width, height);
  const sourceContext = sourceCanvas.getContext("2d");
  sourceContext.putImageData(new ImageData(
    new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height,
  ), 0, 0);
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const outputWidth = Math.max(1, Math.round(width * scale));
  const outputHeight = Math.max(1, Math.round(height * scale));
  const outputCanvas = createCanvas(outputWidth, outputHeight);
  const outputContext = outputCanvas.getContext("2d");
  outputContext.fillStyle = "#fff";
  outputContext.fillRect(0, 0, outputWidth, outputHeight);
  outputContext.drawImage(sourceCanvas, 0, 0, outputWidth, outputHeight);
  let output = outputCanvas.toBuffer("image/jpeg", 82);
  if (output.length > maxBytes) output = outputCanvas.toBuffer("image/jpeg", 60);
  if (output.length > maxBytes) return undefined;
  return {
    ok: true,
    mimeType: "image/jpeg",
    data: output.toString("base64"),
    bytes: output.length,
    width: outputWidth,
    height: outputHeight,
    originalWidth: width,
    originalHeight: height,
  };
}
