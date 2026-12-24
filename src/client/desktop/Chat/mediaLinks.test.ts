import { expect, test } from "bun:test";
import { classifyMediaLink, isMediaPreviewLabel, preferredQrUrls, safeImageSource } from "./mediaLinks.js";

test("original links never become media previews, including media URLs", () => {
  for (const label of ["Original Link", "Open original link", "Original Link · preview image", "打开原始链接", "原始链接 二维码"]) {
    expect(isMediaPreviewLabel(label)).toBe(false);
    expect(classifyMediaLink("https://example.com/product.png", label)).toBeUndefined();
    expect(classifyMediaLink("https://example.com/payment", label)).toBeUndefined();
  }
});

test("previews image and QR links while leaving ordinary links alone", () => {
  expect(classifyMediaLink("https://example.com/pay.png?token=x", "付款")).toEqual({
    url: "https://example.com/pay.png?token=x", kind: "image",
  });
  expect(classifyMediaLink("https://example.com/pay", "打开付款二维码")?.kind).toBe("qr");
  expect(classifyMediaLink("https://example.com/docs", "文档")).toBeUndefined();
  expect(classifyMediaLink("https://example.com/clip.mp4", "视频")?.kind).toBe("video");
  expect(classifyMediaLink("https://example.com/audio.mp3", "音频")?.kind).toBe("audio");
  expect(classifyMediaLink("javascript:alert(1)", "二维码")).toBeUndefined();
  expect(classifyMediaLink("https://user:pass@example.com/", "QR code")).toBeUndefined();
});

test("a reply prefers the QR image over duplicate payment links", () => {
  expect([...preferredQrUrls("[打开支付二维码](https://example.com/pay)\n\n![二维码](https://example.com/qr.png)")])
    .toEqual(["https://example.com/qr.png"]);
  expect([...preferredQrUrls("[订单一二维码](https://example.com/1) [订单二二维码](https://example.com/2)")])
    .toEqual(["https://example.com/1", "https://example.com/2"]);
});

test("image previews reject executable and unsupported data URLs", () => {
  expect(safeImageSource("data:image/png;base64,YWJj")).toBe("data:image/png;base64,YWJj");
  expect(safeImageSource("data:image/svg+xml;base64,YWJj")).toBeUndefined();
  expect(safeImageSource("file:///C:/secret.png")).toBeUndefined();
});
