import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractPdfText,
  MAX_PDF_PAGES_PER_REQUEST,
  parsePdfPageRange,
  readPdfText,
  readPdfTextBytes,
} from "./pdf.js";

const temporaryDirectories: string[] = [];
const previousHome = process.env.VIBEHARNESS_HOME;
const previousConfigDir = process.env.VIBEHARNESS_CONFIG_DIR;

beforeEach(async () => {
  const home = await mkdtemp(join(tmpdir(), "vibeharness-pdf-home-"));
  temporaryDirectories.push(home);
  process.env.VIBEHARNESS_HOME = home;
  process.env.VIBEHARNESS_CONFIG_DIR = join(home, "config");
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.VIBEHARNESS_HOME;
  else process.env.VIBEHARNESS_HOME = previousHome;
  if (previousConfigDir === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
  else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDir;
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })));
});

function createPdfWithText(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  const objects = bodies.map((body, index) => `${index + 1} 0 obj\n${body}\nendobj\n`);
  let document = "%PDF-1.7\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(document));
    document += object;
  }
  const xrefOffset = Buffer.byteLength(document);
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  document += offsets.slice(1).map((offset) =>
    `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(document, "ascii");
}

it("extracts bounded text from the first pages and reports continuation", async () => {
  const result = await extractPdfText(new Uint8Array([1]), async () => ({
    pageCount: 22,
    async pageText(page) { return `Content from page ${page}. `.repeat(8); },
  }));

  expect(result.scanned).toBe(false);
  expect(result.extractedPages).toBe(MAX_PDF_PAGES_PER_REQUEST);
  expect(result.output).toContain("[page 1]");
  expect(result.output).toContain("[page 20]");
  expect(result.output).toContain('pages="21-22" to continue');
  expect(result.output).not.toContain("[page 21]");
});

it("identifies scanned PDFs with no useful text layer", async () => {
  const result = await extractPdfText(new Uint8Array([1]), async () => ({
    pageCount: 2,
    async pageText() { return ""; },
  }));

  expect(result.scanned).toBe(true);
  expect(result.output).toContain("little or no extractable text");
});

it("resumes dense PDF pages without splitting characters or reusing another cached slice", async () => {
  const content = `${"a".repeat(4799)}😀${"b".repeat(100)}`;
  const loader = async () => ({ pageCount: 2, async pageText() { return content; } });
  const bytes = new Uint8Array([42]);
  const first = await readPdfTextBytes(bytes, { loader, pages: "2" });
  expect(first.output).toContain('pages="2", page_text_offset=4800');
  const second = await readPdfTextBytes(bytes, { loader, pages: "2", pageTextOffset: 4800 });
  expect(second.output).toContain("😀bbb");
  expect(second.output).not.toContain("page text continues");
  expect(second.cached).toBe(false);
  expect((await readPdfTextBytes(bytes, { loader, pages: "2", pageTextOffset: 4800 })).cached).toBe(true);
  await expect(readPdfTextBytes(bytes, { loader, pages: "1-2", pageTextOffset: 1 })).rejects.toThrow("one selected PDF page");
  await expect(readPdfTextBytes(bytes, { loader, pages: "2", pageTextOffset: 4801 })).rejects.toThrow("surrogate pair");
});

it("reports unreturned selected pages and releases the document when the preview fills", async () => {
  const readPages: number[] = [];
  let destroyed = false;
  const result = await extractPdfText(new Uint8Array([1]), async () => ({
    pageCount: 9,
    async pageText(page) { readPages.push(page); return "x".repeat(2000); },
    async destroy() { destroyed = true; },
  }), { pages: "2,5,9", maxChars: 512 });
  expect(readPages).toEqual([2]);
  expect(result.output).toContain('pages="5,9"');
  expect(destroyed).toBe(true);
});

it("releases the document if extraction fails or is cancelled", async () => {
  const controller = new AbortController();
  let destroyed = false;
  await expect(extractPdfText(new Uint8Array([1]), async () => ({
    pageCount: 2,
    async pageText() { controller.abort(); return "first page"; },
    async destroy() { destroyed = true; },
  }), { signal: controller.signal })).rejects.toThrow();
  expect(destroyed).toBe(true);
});

it("parses explicit page ranges and enforces the per-call cap", () => {
  expect(parsePdfPageRange("1-3, 5", 8).pages).toEqual([1, 2, 3, 5]);
  expect(parsePdfPageRange("1-30", 4).pages).toEqual([1, 2, 3, 4]);
  expect(() => parsePdfPageRange("1-21", 30)).toThrow("At most 20 PDF pages");
  expect(() => parsePdfPageRange("last", 30)).toThrow("Invalid PDF page range");
  expect(() => parsePdfPageRange("4", 3)).toThrow("No page in");
});

it("reads a PDF file with the injected parser", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-pdf-"));
  temporaryDirectories.push(root);
  const file = join(root, "report.pdf");
  await writeFile(file, "%PDF-test", "utf8");

  const result = await readPdfText(file, {
    loader: async () => ({
      pageCount: 1,
      async pageText() { return "Quarterly report contains readable text."; },
    }),
  });

  expect(result.output).toContain("Quarterly report contains readable text.");
  await expect(stat(join(root, ".vibeharness-cache"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readdir(join(process.env.VIBEHARNESS_HOME!, "cache", "pdf"))).resolves.toHaveLength(1);
});

it("extracts a real PDF text layer with the default parser", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-pdf-real-"));
  temporaryDirectories.push(root);
  const file = join(root, "text-layer.pdf");
  await writeFile(file, createPdfWithText(
    "Hello PDF text layer with more than fifty characters for scan detection.",
  ));

  const result = await readPdfText(file);

  expect(result.scanned).toBe(false);
  expect(result.pages).toBe(1);
  expect(result.output).toContain("Hello PDF text layer with more than fifty characters");
});

it("caches parsed output by content and page selection", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-pdf-cache-"));
  temporaryDirectories.push(root);
  const file = join(root, "report.pdf");
  await writeFile(file, "%PDF-version-one", "utf8");
  let parseCount = 0;
  const loader = async () => {
    parseCount += 1;
    return {
      pageCount: 2,
      async pageText(page: number) { return `Page ${page} content with enough characters to pass the scan check.`; },
    };
  };

  const first = await readPdfText(file, { cacheRoot: root, loader });
  const repeated = await readPdfText(file, { cacheRoot: root, loader });
  const otherRange = await readPdfText(file, { cacheRoot: root, loader, pages: "2" });
  await writeFile(file, "%PDF-version-two", "utf8");
  const changed = await readPdfText(file, { cacheRoot: root, loader });

  expect(first.cached).toBe(false);
  expect(repeated.cached).toBe(true);
  expect(otherRange.cached).toBe(false);
  expect(changed.cached).toBe(false);
  expect(parseCount).toBe(3);
  await expect(readdir(join(root, ".vibeharness-cache", "pdf"))).resolves.toHaveLength(3);
});

it("bounds legacy PDF cache size and leaves unrelated files alone", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-pdf-cache-limit-"));
  temporaryDirectories.push(root);
  const cache = join(root, ".vibeharness-cache", "pdf");
  await mkdir(cache, { recursive: true });
  const hash = "a".repeat(64);
  await Promise.all(Array.from({ length: 130 }, (_, index) =>
    writeFile(join(cache, `${hash}-${index.toString(16).padStart(64, "0")}.json`), "{}")));
  await writeFile(join(cache, `${hash}-${"f".repeat(64)}.json`), Buffer.alloc(256 * 1024 + 1));
  await writeFile(join(cache, "keep.txt"), "unrelated");
  const file = join(root, "report.pdf");
  await writeFile(file, "%PDF-test");
  await readPdfText(file, { cacheRoot: root, loader: async () => ({
    pageCount: 1, async pageText() { return "A sufficiently long document text for extraction."; },
  }) });
  const entries = await readdir(cache);
  expect(entries.filter((name) => name.endsWith(".json")).length).toBeLessThanOrEqual(128);
  expect(entries).toContain("keep.txt");
  expect(entries).not.toContain(`${hash}-${"f".repeat(64)}.json`);
});

it("ignores a cache directory symlink and still returns the parsed PDF", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-pdf-cache-link-"));
  const outside = await mkdtemp(join(tmpdir(), "vibeharness-pdf-cache-outside-"));
  temporaryDirectories.push(root, outside);
  await writeFile(join(root, "report.pdf"), "%PDF-test", "utf8");
  try {
    await symlink(outside, join(root, ".vibeharness-cache"), "junction");
  } catch {
    return;
  }

  const result = await readPdfText(join(root, "report.pdf"), {
    cacheRoot: root,
    loader: async () => ({
      pageCount: 1,
      async pageText() { return "Readable PDF contents longer than fifty characters for scanning."; },
    }),
  });

  expect(result.output).toContain("Readable PDF contents");
  expect(result.cached).toBe(false);
  expect(await readdir(outside)).toEqual([]);
});
