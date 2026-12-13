import { readFile, stat } from "node:fs/promises";

const BYTE_ORDER_MARK = "\uFEFF";
const BINARY_SNIFF_BYTES = 4096;

export const MAX_TEXT_BYTES = 4 * 1024 * 1024;

function detectLineEnding(content: string): "\n" | "\r\n" {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

function forceLineEnding(content: string, ending: "\n" | "\r\n"): string {
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return ending === "\r\n" ? normalized.replace(/\n/g, "\r\n") : normalized;
}

export interface TextFile {
  readonly bom: boolean;
  readonly ending: "\n" | "\r\n";
  readonly content: string;
  readonly originalText: string;
  readonly size: number;
}

export type ReadTextFileResult =
  | { readonly ok: true; readonly file: TextFile }
  | {
      readonly ok: false;
      readonly reason: "missing" | "directory" | "binary" | "not-utf8" | "too-large";
      readonly size: number;
    };

export async function readTextFile(path: string): Promise<ReadTextFileResult> {
  let info;
  try {
    info = await stat(path);
  } catch (error) {
    if (isMissing(error)) return { ok: false, reason: "missing", size: 0 };
    throw error;
  }
  if (info.isDirectory()) return { ok: false, reason: "directory", size: info.size };
  if (info.size > MAX_TEXT_BYTES) {
    return { ok: false, reason: "too-large", size: info.size };
  }

  const bytes = await readFile(path);
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return { ok: false, reason: "binary", size: info.size };
  }
  let originalText: string;
  try {
    originalText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { ok: false, reason: "not-utf8", size: info.size };
  }

  const bom = originalText.startsWith(BYTE_ORDER_MARK);
  const content = bom ? originalText.slice(1) : originalText;
  return {
    ok: true,
    file: {
      bom,
      ending: detectLineEnding(content),
      content,
      originalText,
      size: info.size,
    },
  };
}

export function shapeTextFile(content: string, existing?: TextFile): string {
  if (!existing) return content;
  const normalized = forceLineEnding(content, existing.ending);
  return existing.bom ? `${BYTE_ORDER_MARK}${normalized}` : normalized;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
