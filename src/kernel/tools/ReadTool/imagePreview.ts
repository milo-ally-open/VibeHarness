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
