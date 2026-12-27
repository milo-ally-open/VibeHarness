import type { ImageAttachment } from "@vibeharness/model";
import { MAX_MESSAGE_IMAGES, MAX_IMAGE_BASE64_LENGTH, MAX_RUN_REQUEST_BYTES } from "@vibeharness/model";

export const MAX_RUN_IMAGES = MAX_MESSAGE_IMAGES;
export { MAX_IMAGE_BASE64_LENGTH, MAX_RUN_REQUEST_BYTES };

const SUPPORTED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Validate the provider-neutral image payload accepted by one Agent run. */
export function parseRunImages(value: unknown): readonly ImageAttachment[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TypeError("Images must be an array.");
  if (value.length > MAX_RUN_IMAGES) {
    throw new RangeError(`At most ${MAX_RUN_IMAGES} images may be attached.`);
  }

  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError(`Image ${index + 1} must be an object.`);
    }
    const record = item as Record<string, unknown>;
    if (typeof record.mimeType !== "string" || !SUPPORTED_IMAGE_TYPES.has(record.mimeType)) {
      throw new TypeError(`Image ${index + 1} has an unsupported media type.`);
    }
    if (typeof record.data !== "string"
      || record.data.length === 0
      || record.data.length > MAX_IMAGE_BASE64_LENGTH
      || !BASE64.test(record.data)) {
      throw new TypeError(`Image ${index + 1} has invalid or oversized base64 data.`);
    }
    return { mimeType: record.mimeType, data: record.data };
  });
}
