import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { unzipSync } from "fflate";
import type { Ream as ReamDocument } from "reamkit";
import { sliceLinesForModel } from "../../workspace/Files/lineSlice.js";
import { estimateTextTokens } from "../Window/tokenBudget.js";

export const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 128 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 4096;
const MAX_SHEET_ROWS = 100_000;
const MAX_SHEET_COLUMNS = 128;
const SPREADSHEETS = new Set([".xlsx", ".xls", ".xlsm", ".xlsb", ".ods", ".csv", ".tsv"]);
const DOCUMENTS = new Set([".docx", ".doc", ".pptx", ".ppt", ".odt", ".odp"]);
const MAX_OPEN_DOCUMENT_CONTENT_BYTES = 32 * 1024 * 1024;

/** Caches are scoped to one read operation so mutable buffers cannot retain stale results across calls. */
export type OfficeDocumentCache = {
  readonly validatedArchives: WeakSet<Uint8Array>;
  readonly parsedDocuments: WeakMap<Uint8Array, Promise<ReamDocument>>;
  readonly markdownDocuments: WeakMap<Uint8Array, Promise<string>>;
};

export function createOfficeDocumentCache(): OfficeDocumentCache {
  return {
    validatedArchives: new WeakSet(),
    parsedDocuments: new WeakMap(),
    markdownDocuments: new WeakMap(),
  };
}

export function isOfficeDocument(path: string): boolean {
  const extension = extname(path).toLowerCase();
  return SPREADSHEETS.has(extension) || DOCUMENTS.has(extension);
}

export type OfficeReadOptions = {
  readonly offset: number;
  readonly limit: number;
  readonly sheet?: string;
  readonly budgetTokens: number;
  readonly maxChars: number;
  readonly signal?: AbortSignal;
};

export async function readOfficeDocument(file: string, options: OfficeReadOptions): Promise<string> {
  const info = await stat(file);
  if (info.size > MAX_DOCUMENT_BYTES) throw new RangeError("Office document exceeds the 32 MiB extraction limit.");
  options.signal?.throwIfAborted();
  const bytes = await readFile(file, options.signal ? { signal: options.signal } : undefined);
  return readOfficeDocumentBytes(bytes, extname(file).toLowerCase(), options);
}

/** Share the source buffer with visual extraction and avoid rereading the document. */
export async function readOfficeDocumentBytes(
  bytes: Uint8Array,
  extension: string,
  options: OfficeReadOptions,
  cache?: OfficeDocumentCache,
): Promise<string> {
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new RangeError("Office document exceeds the 32 MiB extraction limit.");
  options.signal?.throwIfAborted();
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) validateZipSize(bytes, cache);
  if (SPREADSHEETS.has(extension)) return readSpreadsheet(bytes, extension, options);
  if (options.sheet) throw new Error("The sheet parameter is only available for spreadsheets.");
  if (extension === ".odt" || extension === ".odp") {
    return sliceText(readOpenDocumentText(bytes, extension), options);
  }
  const markdown = await readReamOfficeMarkdown(bytes, cache);
  options.signal?.throwIfAborted();
  return sliceText(markdown, options);
}

/** Parse each immutable source buffer once while it is being used by Read. */
export function parseReamOfficeDocument(bytes: Uint8Array, cache?: OfficeDocumentCache): Promise<ReamDocument> {
  const cached = cache?.parsedDocuments.get(bytes);
  if (cached) return cached;
  const promise = import("reamkit").then(({ Ream }) => Ream.parse(bytes));
  cache?.parsedDocuments.set(bytes, promise);
  if (cache) void promise.catch(() => {
    if (cache.parsedDocuments.get(bytes) === promise) cache.parsedDocuments.delete(bytes);
  });
  return promise;
}

/** Reuse Markdown conversion for text extraction and visual font selection. */
export function readReamOfficeMarkdown(bytes: Uint8Array, cache?: OfficeDocumentCache): Promise<string> {
  const cached = cache?.markdownDocuments.get(bytes);
  if (cached) return cached;
  const promise = parseReamOfficeDocument(bytes, cache)
    .then(async (document) => new TextDecoder().decode(await document.convert("md", { images: "drop" })));
  cache?.markdownDocuments.set(bytes, promise);
  if (cache) void promise.catch(() => {
    if (cache.markdownDocuments.get(bytes) === promise) cache.markdownDocuments.delete(bytes);
  });
  return promise;
}

/** Extract OpenDocument text locally without resolving external XML entities. */
function readOpenDocumentText(bytes: Uint8Array, extension: string): string {
  let contentXml: Uint8Array | undefined;
  let contentTooLarge = false;
  const entries = unzipSync(bytes, { filter: (entry) => {
    if (entry.name !== "content.xml") return false;
    if (entry.originalSize > MAX_OPEN_DOCUMENT_CONTENT_BYTES) {
      contentTooLarge = true;
      return false;
    }
    return true;
  } });
  contentXml = entries["content.xml"];
  if (contentTooLarge) throw new RangeError("OpenDocument content.xml exceeds the 32 MiB extraction limit.");
  if (!contentXml) throw new TypeError("OpenDocument archive does not contain content.xml.");

  const xml = new TextDecoder().decode(contentXml);
  const paragraphs: string[] = [];
  let paragraph: { readonly heading: boolean; text: string } | undefined;
  let slideNumber = 0;
  let cursor = 0;
  while (cursor < xml.length) {
    const open = xml.indexOf("<", cursor);
    if (open < 0) {
      if (paragraph) paragraph.text += decodeXmlText(xml.slice(cursor));
      break;
    }
    if (paragraph && open > cursor) paragraph.text += decodeXmlText(xml.slice(cursor, open));
    if (xml.startsWith("<!--", open)) {
      const end = xml.indexOf("-->", open + 4);
      cursor = end < 0 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", open)) {
      const end = xml.indexOf("]]>", open + 9);
      if (paragraph) paragraph.text += xml.slice(open + 9, end < 0 ? xml.length : end);
      cursor = end < 0 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith("<?", open)) {
      const end = xml.indexOf("?>", open + 2);
      cursor = end < 0 ? xml.length : end + 2;
      continue;
    }
    const close = findXmlTagEnd(xml, open + 1);
    if (close < 0) break;
    const tag = xml.slice(open + 1, close);
    cursor = close + 1;
    if (tag.startsWith("!")) continue;

    const match = /^\s*(\/)?\s*([\w:.-]+)([\s\S]*?)\s*(\/)?\s*$/u.exec(tag);
    if (!match) continue;
    const closing = Boolean(match[1]);
    const qualifiedName = match[2]!;
    const localName = qualifiedName.slice(qualifiedName.lastIndexOf(":") + 1).toLowerCase();
    const attributes = match[3] ?? "";
    const selfClosing = Boolean(match[4]);

    if (closing) {
      if ((localName === "p" || localName === "h") && paragraph) {
        appendOpenDocumentParagraph(paragraphs, paragraph);
        paragraph = undefined;
      }
      continue;
    }
    if (extension === ".odp" && localName === "page") {
      slideNumber += 1;
      const name = /(?:^|\s)[\w.-]*:?name\s*=\s*(["'])(.*?)\1/u.exec(attributes)?.[2];
      paragraphs.push(`[Slide ${decodeXmlText(name || String(slideNumber))}]`);
    }
    if ((localName === "p" || localName === "h") && !paragraph) {
      paragraph = { heading: localName === "h", text: "" };
      if (selfClosing) {
        appendOpenDocumentParagraph(paragraphs, paragraph);
        paragraph = undefined;
      }
      continue;
    }
    if (!paragraph) continue;
    if (localName === "s") {
      const count = Number(/(?:^|\s)[\w.-]*:?c\s*=\s*(["'])(\d+)\1/u.exec(attributes)?.[2] ?? "1");
      paragraph.text += " ".repeat(Math.min(10_000, Math.max(1, count)));
    } else if (localName === "tab") {
      paragraph.text += "\t";
    } else if (localName === "line-break") {
      paragraph.text += "\n";
    }
    if (selfClosing && (localName === "p" || localName === "h") && paragraph) {
      appendOpenDocumentParagraph(paragraphs, paragraph);
      paragraph = undefined;
    }
  }
  if (paragraph) appendOpenDocumentParagraph(paragraphs, paragraph);
  return paragraphs.join("\n");
}

function findXmlTagEnd(xml: string, start: number): number {
  let quote: string | undefined;
  let subsetDepth = 0;
  for (let index = start; index < xml.length; index += 1) {
    const character = xml[index]!;
    if (quote) {
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === "\"" || character === "'") quote = character;
    else if (character === "[") subsetDepth += 1;
    else if (character === "]") subsetDepth = Math.max(0, subsetDepth - 1);
    else if (character === ">" && subsetDepth === 0) return index;
  }
  return -1;
}

function decodeXmlText(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/giu, (entity, code: string) => {
    const named: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
    if (code[0] !== "#") return named[code.toLowerCase()] ?? entity;
    const point = code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
    return Number.isSafeInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

function appendOpenDocumentParagraph(
  paragraphs: string[],
  paragraph: { readonly heading: boolean; readonly text: string },
): void {
  const text = paragraph.text.trim();
  if (text) paragraphs.push(paragraph.heading ? `# ${text}` : text);
}

export function validateZipSize(bytes: Uint8Array, cache?: OfficeDocumentCache): void {
  if (cache?.validatedArchives.has(bytes)) return;
  let total = 0;
  let entries = 0;
  unzipSync(bytes, { filter: (entry) => {
    total += entry.originalSize;
    entries += 1;
    if (total > MAX_EXPANDED_BYTES || entries > MAX_ZIP_ENTRIES) {
      throw new RangeError("Office archive exceeds the extraction size or entry limit.");
    }
    return false;
  } });
  cache?.validatedArchives.add(bytes);
}

function sliceText(text: string, options: {
  readonly offset: number; readonly limit: number; readonly budgetTokens: number; readonly maxChars: number;
}): string {
  const lines = text.split(/\r?\n/);
  return sliceLinesForModel(lines.map((line, index) => ({ number: index + 1, text: line })), {
    budgetTokens: options.budgetTokens, startLine: options.offset, totalLines: lines.length,
    maxLines: options.limit, maxCharacters: options.maxChars, cost: estimateTextTokens,
  }).text;
}

async function readSpreadsheet(bytes: Uint8Array, extension: string, options: {
  readonly offset: number; readonly limit: number; readonly sheet?: string;
  readonly budgetTokens: number; readonly maxChars: number; readonly signal?: AbortSignal;
}): Promise<string> {
  if (options.offset > MAX_SHEET_ROWS) throw new RangeError("Spreadsheet row offset exceeds 100,000.");
  const xlsx = await import("@e965/xlsx");
  options.signal?.throwIfAborted();
  const isDelimited = extension === ".csv" || extension === ".tsv";
  const input = isDelimited ? decodeDelimited(bytes) : bytes;
  const type = isDelimited ? "string" : "array";
  const metadata = xlsx.read(input, { type, bookSheets: true });
  const names = metadata.SheetNames;
  const sheet = options.sheet ?? names[0];
  if (!sheet || !names.includes(sheet)) throw new Error(`Unknown sheet. Available sheets: ${names.join(", ") || "(none)"}.`);
  const limit = Math.min(options.limit, MAX_SHEET_ROWS - options.offset + 1);
  const book = xlsx.read(input, {
    type, sheets: sheet, sheetRows: options.offset + limit - 1, cellFormula: false, cellHTML: false,
  });
  options.signal?.throwIfAborted();
  const worksheet = book.Sheets[sheet];
  if (!worksheet) throw new Error(`Cannot read sheet ${sheet}.`);
  const fullRef = worksheet["!fullref"] ?? worksheet["!ref"];
  const range = fullRef ? xlsx.utils.decode_range(fullRef) : undefined;
  const totalRows = range ? range.e.r + 1 : 0;
  const endRow = Math.min(totalRows, options.offset + limit - 1);
  const startRow = options.offset - 1;
  const rows = range && startRow < endRow ? xlsx.utils.sheet_to_json<unknown[]>(worksheet, {
    header: 1, raw: false, defval: "", blankrows: true,
    range: { s: { r: startRow, c: 0 }, e: { r: endRow - 1, c: Math.min(range.e.c, MAX_SHEET_COLUMNS - 1) } },
  }) : [];
  const lines = rows.map((row) => JSON.stringify(row));
  const slice = sliceLinesForModel(lines.map((text, index) => ({ number: startRow + index + 1, text })), {
    budgetTokens: options.budgetTokens, startLine: options.offset, totalLines: totalRows,
    maxLines: limit, maxCharacters: Math.max(256, options.maxChars - 512), cost: estimateTextTokens,
  });
  const columns = range && range.e.c >= MAX_SHEET_COLUMNS ? " Only the first 128 columns are shown." : "";
  return `Spreadsheet sheets: ${names.join(", ")}. Selected: ${sheet}. Total rows: ${totalRows}.${columns}\n${slice.text}`;
}

function decodeDelimited(bytes: Uint8Array): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}
