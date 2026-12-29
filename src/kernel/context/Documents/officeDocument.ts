import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { unzipSync } from "fflate";
import { sliceLinesForModel } from "../../workspace/Files/lineSlice.js";
import { estimateTextTokens } from "../Window/tokenBudget.js";

export const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 128 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 4096;
const MAX_SHEET_ROWS = 100_000;
const MAX_SHEET_COLUMNS = 128;
const SPREADSHEETS = new Set([".xlsx", ".xls", ".xlsm", ".xlsb", ".ods", ".csv", ".tsv"]);
const DOCUMENTS = new Set([".docx", ".doc", ".pptx", ".ppt"]);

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
export async function readOfficeDocumentBytes(bytes: Uint8Array, extension: string, options: OfficeReadOptions): Promise<string> {
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new RangeError("Office document exceeds the 32 MiB extraction limit.");
  options.signal?.throwIfAborted();
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) validateZipSize(bytes);
  if (SPREADSHEETS.has(extension)) return readSpreadsheet(bytes, extension, options);
  if (options.sheet) throw new Error("The sheet parameter is only available for spreadsheets.");
  const { Ream } = await import("reamkit");
  options.signal?.throwIfAborted();
  const document = Ream.parse(bytes);
  const markdown = new TextDecoder().decode(await document.convert("md", { images: "drop" }));
  options.signal?.throwIfAborted();
  return sliceText(markdown, options);
}

export function validateZipSize(bytes: Uint8Array): void {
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
