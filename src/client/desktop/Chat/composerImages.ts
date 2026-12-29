import { translate } from "../I18n/i18n.js";
import { MAX_MESSAGE_IMAGES, MAX_IMAGE_BASE64_LENGTH } from "@vibeharness/model";
import { composerImageMime } from "./composerAttachments.js";

export type ComposerImage = {
  readonly id: string;
  readonly mimeType: string;
  readonly data: string;
  readonly dataUrl: string;
  readonly name: string;
};

export const MAX_COMPOSER_IMAGES = MAX_MESSAGE_IMAGES;
export const MAX_IMAGE_EDGE = 2_048;

const SUPPORTED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error(translate("composerImages.readError")));
    reader.readAsDataURL(file);
  });
}

function base64Of(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : "";
}

function resizeImage(
  bitmap: ImageBitmap,
  ratio: number,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const context = canvas.getContext("2d");
  if (!context) return Promise.resolve(null);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
}

/** Preserve GIFs and encode resized images only after their size is bounded. */
export async function prepareComposerImage(file: File): Promise<ComposerImage> {
  const inferred = composerImageMime(file);
  if (inferred && !SUPPORTED_IMAGE_TYPES.has(file.type)) {
    file = new File([file], file.name, { type: inferred, lastModified: file.lastModified });
  }
  if (!SUPPORTED_IMAGE_TYPES.has(file.type)) {
    throw new TypeError(translate("composerImages.unsupportedType", { type: file.type || file.name }));
  }

  let output: Blob = file;
  const fits = (blob: Blob) => 4 * Math.ceil(blob.size / 3) <= MAX_IMAGE_BASE64_LENGTH;
  if (file.type !== "image/gif") {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (bitmap) {
      try {
        let ratio = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
        let usePng = file.type === "image/png";
        let quality = 0.92;
        if (ratio < 1 || !fits(file)) {
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const next = await resizeImage(bitmap, ratio, usePng ? "image/png" : "image/jpeg", quality);
            if (!next) break;
            output = next;
            if (fits(output)) break;
            ratio *= 0.75;
            if (usePng && attempt >= 1) usePng = false;
            if (!usePng) quality = Math.max(0.6, quality - 0.1);
          }
        }
      } finally {
        bitmap.close();
      }
    }
  }

  if (!fits(output)) throw new RangeError(translate("composerImages.tooLarge", { name: file.name || translate("composerImages.defaultName") }));
  const dataUrl = await readAsDataUrl(output);
  const mimeType = output.type || file.type;
  const data = base64Of(dataUrl);
  if (!data || data.length > MAX_IMAGE_BASE64_LENGTH) {
    throw new RangeError(translate("composerImages.tooLarge", { name: file.name || translate("composerImages.defaultName") }));
  }
  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    mimeType,
    data,
    dataUrl,
    name: file.name || "image",
  };
}
