import type { ImageAttachment } from "@vibeharness/sdk";
import { basename } from "node:path";
import { createCanvas } from "@napi-rs/canvas";

/** Render a bounded, legible preview of extracted text or tabular data. */
export function renderTextPreview(path: string, text: string): ImageAttachment {
  const width = 1200, height = 1400, margin = 40, lineHeight = 29;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#1f2937"; ctx.font = "bold 23px sans-serif";
  ctx.fillText(basename(path).slice(0, 90), margin, 42, width - margin * 2);
  ctx.fillStyle = "#64748b"; ctx.fillRect(margin, 58, width - margin * 2, 1);
  ctx.font = '20px monospace'; ctx.fillStyle = "#111827";
  const lines = text.split(/\r?\n/, 47);
  for (const [index, line] of lines.entries()) {
    // Limit work on unusually long source lines and fit the visible text to the canvas.
    const chars = Array.from(line.slice(0, 240));
    if (ctx.measureText(chars.join("")).width > width - margin * 2) {
      let low = 0, high = chars.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (ctx.measureText(chars.slice(0, middle).join("")).width <= width - margin * 2) low = middle;
        else high = middle - 1;
      }
      chars.length = low;
    }
    ctx.fillText(chars.join(""), margin, 91 + index * lineHeight);
  }
  return { mimeType: "image/jpeg", data: canvas.toBuffer("image/jpeg", 85).toString("base64"), label: "Generated text preview" };
}
