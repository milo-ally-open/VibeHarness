import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveGlobalAppCacheRoot } from "../../platform/storagePaths.js";

export const MAX_PDF_BYTES = 64 * 1024 * 1024;
export const MAX_PDF_PAGES_PER_REQUEST = 20;
export const MAX_PDF_PREVIEW_CHARS = 16_000;
export const MAX_PDF_PAGE_CHARS = 4_800;
const MAX_PDF_CACHE_ENTRIES = 128;
const MAX_PDF_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_PDF_CACHE_FILE_BYTES = 256 * 1024;
const preparedCacheDirectories = new Map<string, Promise<void>>();
const cacheWrites = new Map<string, Promise<void>>();

export interface PdfDocument {
  readonly pageCount: number;
  pageText(page: number): Promise<string>;
  destroy?(): Promise<void>;
}

export type PdfLoader = (data: Uint8Array) => Promise<PdfDocument>;

export interface PdfTextResult {
  readonly output: string;
  readonly scanned: boolean;
  readonly pages: number;
  readonly extractedPages: number;
  readonly characters: number;
  readonly cached: boolean;
}

export interface PdfTextOptions {
  readonly pages?: string;
  /** One-based UTF-16 character offset within a single selected page. */
  readonly pageTextOffset?: number;
  readonly maxChars?: number;
  readonly cacheRoot?: string;
  readonly cache?: boolean;
  readonly signal?: AbortSignal;
}

const defaultPdfLoader: PdfLoader = async (data) => {
  const specifier = "pdfjs-dist/legacy/build/pdf.mjs";
  const pdfjs = await import(specifier) as unknown as {
    getDocument(options: Record<string, unknown>): {
      destroy(): Promise<void>;
      promise: Promise<{
        numPages: number;
        getPage(page: number): Promise<{
          cleanup(): void;
          getTextContent(): Promise<{
            items: Array<{ str?: string; hasEOL?: boolean }>;
          }>;
        }>;
      }>;
    };
  };
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    disableFontFace: true,
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
  });
  const document = await task.promise.catch(async (error: unknown) => {
    await task.destroy();
    throw error;
  });

  return {
    pageCount: document.numPages,
    async pageText(page) {
      const pageHandle = await document.getPage(page);
      try {
        const content = await pageHandle.getTextContent();
        return content.items.map((item) =>
          `${item.str ?? ""}${item.hasEOL ? "\n" : ""}`,
        ).join("");
      } finally {
        pageHandle.cleanup();
      }
    },
    destroy: () => task.destroy(),
  };
};

export async function readPdfText(
  file: string,
  options: PdfTextOptions & { readonly loader?: PdfLoader } = {},
): Promise<PdfTextResult> {
  const fileInfo = await stat(file);
  if (!fileInfo.isFile()) throw new TypeError("PDF path is not a file.");
  if (fileInfo.size > MAX_PDF_BYTES) {
    throw new RangeError(`PDF exceeds the ${MAX_PDF_BYTES} byte extraction limit.`);
  }

  options.signal?.throwIfAborted();
  const data = await readFile(file, options.signal ? { signal: options.signal } : undefined);
  return readPdfTextBytes(data, options);
}

/** Reuse the same PDF bytes for text extraction and visual rendering. */
export async function readPdfTextBytes(
  data: Uint8Array,
  options: PdfTextOptions & { readonly loader?: PdfLoader } = {},
): Promise<PdfTextResult> {
  options.signal?.throwIfAborted();
  if (data.byteLength > MAX_PDF_BYTES) {
    throw new RangeError(`PDF exceeds the ${MAX_PDF_BYTES} byte extraction limit.`);
  }
  const dataHash = createHash("sha256").update(data).digest("hex");
  const maxChars = options.maxChars ?? MAX_PDF_PREVIEW_CHARS;
  const selection = options.pages?.trim() ?? "default";
  // Without an explicit application home, avoid writing derived data to the system drive.
  const cacheDir = options.cache === false || (!options.cacheRoot && !process.env.VIBEHARNESS_HOME?.trim())
    ? undefined
    : await ensurePdfCacheDirectory(options.cacheRoot).catch(() => undefined);
  if (cacheDir) {
    let preparation = preparedCacheDirectories.get(cacheDir);
    if (!preparation) {
      preparation = prunePdfCache(cacheDir).catch(() => undefined);
      preparedCacheDirectories.set(cacheDir, preparation);
      if (preparedCacheDirectories.size > 32) preparedCacheDirectories.delete(preparedCacheDirectories.keys().next().value!);
    }
    await preparation;
    const rangeHash = createHash("sha256")
      .update(`v3:${selection}:${options.pageTextOffset ?? "default"}:${maxChars}`)
      .digest("hex");
    const cacheFileName = `${dataHash}-${rangeHash}.json`;
    const cachePath = join(cacheDir, cacheFileName);
    const cached = await readCachedResult(cachePath, dataHash);
    options.signal?.throwIfAborted();
    if (cached) return { ...cached, cached: true };
    const result = await extractPdfText(data, options.loader ?? defaultPdfLoader, options);
    await writeCachedResult(cacheDir, cachePath, dataHash, result);
    return result;
  }
  return extractPdfText(data, options.loader ?? defaultPdfLoader, options);
}

export async function extractPdfText(
  data: Uint8Array,
  loader: PdfLoader = defaultPdfLoader,
  options: PdfTextOptions = {},
): Promise<PdfTextResult> {
  if (data.byteLength > MAX_PDF_BYTES) {
    throw new RangeError(`PDF exceeds the ${MAX_PDF_BYTES} byte extraction limit.`);
  }

  options.signal?.throwIfAborted();
  const document = await loader(data);
  try {
    const previewLimit = Math.max(
      512,
      Math.min(MAX_PDF_PREVIEW_CHARS, options.maxChars ?? MAX_PDF_PREVIEW_CHARS),
    );
    const pageCount = Math.max(0, document.pageCount);
    const selectedPages = parsePdfPageRange(options.pages, pageCount).pages;
    if (options.pageTextOffset !== undefined && (!Number.isSafeInteger(options.pageTextOffset)
      || options.pageTextOffset < 1 || selectedPages.length !== 1)) {
      throw new RangeError("page_text_offset requires one selected PDF page and a positive character offset.");
    }
    const pages: Array<{ page: number; text: string }> = [];
    let characters = 0;
    let usedCharacters = 0;

    for (const page of selectedPages) {
      options.signal?.throwIfAborted();
      const prefix = `[page ${page}]`;
      const remaining = previewLimit - usedCharacters;
      // Stop before extracting pages that cannot fit in the response.
      if (remaining <= prefix.length + 1) break;
      const text = (await document.pageText(page)).trim();
      characters += text.length;
      const start = (options.pageTextOffset ?? 1) - 1;
      if (start > text.length) throw new RangeError(`page_text_offset exceeds the text length of PDF page ${page}.`);
      if (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start] ?? "")) {
        throw new RangeError("page_text_offset must not split a UTF-16 surrogate pair.");
      }
      let end = Math.min(text.length, start + Math.min(MAX_PDF_PAGE_CHARS, remaining - prefix.length - 1));
      // Never split a UTF-16 surrogate pair at a continuation boundary.
      if (end < text.length && end > start && /[\uD800-\uDBFF]/u.test(text[end - 1]!)
        && /[\uDC00-\uDFFF]/u.test(text[end]!)) end -= 1;
      const boundedText = text.slice(start, end);
      const truncated = end < text.length;
      const section = text.length === 0
        ? `${prefix} (no extractable text)`
        : `${prefix}\n${boundedText}${truncated ? `\n... [page text continues; call read with pages="${page}", page_text_offset=${end + 1}, modality="text"]` : ""}`;
      pages.push({ page, text: section });
      usedCharacters += section.length + 1;
    }

    const averageCharacters = pages.length === 0 ? 0 : characters / pages.length;
    const scanned = pageCount === 0 || averageCharacters < 50;
    const nextSelected = selectedPages[pages.length];
    const lastRequested = selectedPages.at(-1) ?? 0;
    const continuation = nextSelected !== undefined
      ? `\n... [selected pages remain; call read with pages="${selectedPages.slice(pages.length).join(",")}"]`
      : lastRequested < pageCount
        ? `\n... [more pages available; call read with pages="${lastRequested + 1}-${Math.min(
          pageCount,
          lastRequested + MAX_PDF_PAGES_PER_REQUEST,
        )}" to continue]`
        : "";
    const output = [
      `PDF text preview (${pageCount} pages; extracted ${characters} characters; selected ${selectedPages.join(", ")}):`,
      ...pages.map((page) => page.text),
      ...(scanned ? ["This PDF has little or no extractable text; it may be a scan."] : []),
      continuation,
    ].filter(Boolean).join("\n\n");

    return { output, scanned, pages: pageCount, extractedPages: pages.length, characters, cached: false };
  } finally {
    await document.destroy?.();
  }
}

async function ensurePdfCacheDirectory(customCacheRoot?: string): Promise<string> {
  const baseRoot = customCacheRoot
    ? await realpath(resolve(customCacheRoot))
    : await (async () => {
      const globalRoot = resolveGlobalAppCacheRoot();
      await mkdir(globalRoot, { recursive: true });
      return realpath(globalRoot);
    })();
  const cacheRoot = customCacheRoot ? join(baseRoot, ".vibeharness-cache") : baseRoot;
  if (customCacheRoot) {
    await mkdir(cacheRoot, { recursive: true });
    const cacheRootInfo = await lstat(cacheRoot);
    if (!cacheRootInfo.isDirectory() || cacheRootInfo.isSymbolicLink()) {
      throw new TypeError("PDF cache root must be a real directory.");
    }
    const actualRoot = await realpath(cacheRoot);
    if (!isWithin(baseRoot, actualRoot)) {
      throw new TypeError("PDF cache root escapes the workspace.");
    }
  }

  const actualRoot = await realpath(cacheRoot);
  const pdfDirectory = join(actualRoot, "pdf");
  await mkdir(pdfDirectory, { recursive: true });
  const pdfDirectoryInfo = await lstat(pdfDirectory);
  if (!pdfDirectoryInfo.isDirectory() || pdfDirectoryInfo.isSymbolicLink()) {
    throw new TypeError("PDF cache directory must be a real directory.");
  }
  const actualPdfDirectory = await realpath(pdfDirectory);
  if (!isWithin(actualRoot, actualPdfDirectory)) {
    throw new TypeError("PDF cache directory escapes the cache root.");
  }
  return actualPdfDirectory;
}

async function readCachedResult(
  cachePath: string,
  dataHash: string,
): Promise<Omit<PdfTextResult, "cached"> | undefined> {
  try {
    const info = await lstat(cachePath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_PDF_CACHE_FILE_BYTES) return undefined;
    const cache = JSON.parse(await readFile(cachePath, "utf8")) as {
      version?: unknown;
      dataHash?: unknown;
      result?: Partial<PdfTextResult>;
    };
    const result = cache.result;
    if (cache.version !== 1 || cache.dataHash !== dataHash
      || typeof result?.output !== "string"
      || typeof result.scanned !== "boolean"
      || !Number.isSafeInteger(result.pages)
      || !Number.isSafeInteger(result.extractedPages)
      || !Number.isSafeInteger(result.characters)) {
      return undefined;
    }
    return {
      output: result.output,
      scanned: result.scanned,
      pages: result.pages!,
      extractedPages: result.extractedPages!,
      characters: result.characters!,
    };
  } catch {
    return undefined;
  }
}

async function writeCachedResult(
  cacheDir: string,
  cachePath: string,
  dataHash: string,
  result: PdfTextResult,
): Promise<void> {
  const serialized = JSON.stringify({ version: 1, dataHash, result });
  if (Buffer.byteLength(serialized) > MAX_PDF_CACHE_FILE_BYTES) return;
  const previous = cacheWrites.get(cacheDir) ?? Promise.resolve();
  const write = previous.then(async () => {
    const temporaryPath = join(cacheDir, `.pdf-${randomUUID()}.tmp`);
    try {
      await writeFile(temporaryPath, serialized, {
        encoding: "utf8",
        flag: "wx",
      });
      await rename(temporaryPath, cachePath);
      await prunePdfCache(cacheDir);
    } catch {
      await unlink(temporaryPath).catch(() => undefined);
    }
  });
  cacheWrites.set(cacheDir, write);
  try { await write; }
  finally { if (cacheWrites.get(cacheDir) === write) cacheWrites.delete(cacheDir); }
}

async function prunePdfCache(cacheDir: string): Promise<void> {
  const cacheFiles = (await readdir(cacheDir))
    .filter((name) => /^[a-f0-9]{64}-[a-f0-9]{64}\.json$/.test(name));
  const ages = (await Promise.all(cacheFiles.map(async (name) => {
    const path = join(cacheDir, name);
    const info = await lstat(path).catch(() => undefined);
    return info?.isFile() && !info.isSymbolicLink() ? { path, modified: info.mtimeMs, bytes: info.size } : undefined;
  }))).filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
  ages.sort((left, right) => right.modified - left.modified);
  let bytes = 0;
  const expired = ages.filter((entry, index) => {
    if (index >= MAX_PDF_CACHE_ENTRIES || entry.bytes > MAX_PDF_CACHE_FILE_BYTES || bytes + entry.bytes > MAX_PDF_CACHE_BYTES) return true;
    bytes += entry.bytes;
    return false;
  });
  await Promise.all(expired.map(({ path }) => unlink(path).catch(() => undefined)));
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export function parsePdfPageRange(
  expression: string | undefined,
  pageCount: number,
): { readonly pages: number[] } {
  if (!Number.isSafeInteger(pageCount) || pageCount < 0) {
    throw new RangeError("PDF has an invalid page count.");
  }
  const total = Math.max(pageCount, 1);
  const raw = expression?.trim();
  if (!raw) {
    return {
      pages: Array.from(
        { length: Math.min(pageCount, MAX_PDF_PAGES_PER_REQUEST) },
        (_, index) => index + 1,
      ),
    };
  }

  const selected = new Set<number>();
  for (const token of raw.split(",")) {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(token.trim());
    if (!match) {
      throw new TypeError(
        `Invalid PDF page range "${token}". Use "1-5", "3", or "1-3,7".`,
      );
    }
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
      throw new TypeError(`Invalid PDF page range "${token}".`);
    }
    for (let page = start; page <= Math.min(end, total); page += 1) {
      if (page <= pageCount) selected.add(page);
      if (selected.size > MAX_PDF_PAGES_PER_REQUEST) {
        throw new RangeError(`At most ${MAX_PDF_PAGES_PER_REQUEST} PDF pages can be read at once.`);
      }
    }
  }

  if (selected.size === 0) {
    throw new RangeError(`No page in "${raw}" exists in this ${pageCount}-page PDF.`);
  }
  return { pages: [...selected].sort((left, right) => left - right) };
}
