import { describe, expect, test } from "bun:test";
import { MAX_IMAGE_BASE64_LENGTH, parseRunImages } from "./runImages.js";

describe("parseRunImages", () => {
  test("allows an omitted image list and parses provider-neutral image data", () => {
    expect(parseRunImages(undefined)).toBeUndefined();
    expect(parseRunImages([{ mimeType: "image/png", data: "aGVsbG8=" }]))
      .toEqual([{ mimeType: "image/png", data: "aGVsbG8=" }]);
  });

  test("rejects malformed image records and unsupported media types", () => {
    expect(() => parseRunImages([null])).toThrow("must be an object");
    expect(() => parseRunImages([{ mimeType: "image/svg+xml", data: "PHN2Zz4=" }]))
      .toThrow("unsupported media type");
    expect(() => parseRunImages([{ mimeType: "image/jpeg", data: "not base64" }]))
      .toThrow("invalid or oversized base64");
  });

  test("enforces MeowCode's image-count and per-image payload bounds", () => {
    const smallImage = { mimeType: "image/webp", data: "YQ==" };
    expect(() => parseRunImages([smallImage, smallImage, smallImage, smallImage]))
      .toThrow("At most 3 images");
    expect(() => parseRunImages([{
      mimeType: "image/png",
      data: "A".repeat(MAX_IMAGE_BASE64_LENGTH + 4),
    }])).toThrow("invalid or oversized base64");
  });
});
