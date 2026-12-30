import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import * as xlsx from "@e965/xlsx";
import {
  createOfficeDocumentCache,
  isOfficeDocument,
  parseReamOfficeDocument,
  readOfficeDocument,
  readOfficeDocumentBytes,
  readReamOfficeMarkdown,
} from "./officeDocument.js";

const roots: string[] = [];
async function temporaryFile(name: string, content: Uint8Array | string) {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-office-"));
  roots.push(root);
  const file = join(root, name);
  await writeFile(file, content);
  return file;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const options = { offset: 1, limit: 20, budgetTokens: 2000, maxChars: 8000 };

test("reads spreadsheet tabs and resumes by row", async () => {
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([["Name", "Value"], ["Alpha", 12], ["Beta", 34]]), "Data");
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([["Other", "中文"]]), "Notes");
  const file = await temporaryFile("book.xlsx", xlsx.write(book, { type: "buffer", bookType: "xlsx" }) as Uint8Array);
  const text = await readOfficeDocument(file, { ...options, offset: 2, limit: 1, sheet: "Data" });
  expect(text).toContain("Data, Notes");
  expect(text).toContain('2: ["Alpha","12"]');
  expect(text).toContain("offset=3");
  expect(text).not.toContain("Beta");
  expect(await readOfficeDocument(file, { ...options, sheet: "Notes" })).toContain("中文");
  await expect(readOfficeDocument(file, { ...options, sheet: "missing" })).rejects.toThrow("Unknown sheet");
});

test("reads Unicode CSV with quoted fields", async () => {
  const file = await temporaryFile("data.csv", '\ufeff名称,备注\n甲,"hello, world"\n乙,完成\n');
  const text = await readOfficeDocument(file, options);
  expect(text).toContain("名称");
  expect(text).toContain("hello, world");
  expect(text).toContain("完成");
});

test("extracts Word paragraphs from an OOXML document", async () => {
  const xml = {
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Office sample 中文</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
  };
  const bytes = zipSync(Object.fromEntries(Object.entries(xml).map(([key, value]) => [key, strToU8(value)])));
  const file = await temporaryFile("sample.docx", bytes);
  const cache = createOfficeDocumentCache();
  const firstParse = parseReamOfficeDocument(bytes, cache);
  expect(parseReamOfficeDocument(bytes, cache)).toBe(firstParse);
  const firstMarkdown = readReamOfficeMarkdown(bytes, cache);
  expect(readReamOfficeMarkdown(bytes, cache)).toBe(firstMarkdown);
  expect(await firstMarkdown).toContain("Office sample 中文");
  expect(await readOfficeDocumentBytes(bytes, ".docx", options, cache)).toContain("Office sample 中文");
  expect(await readOfficeDocument(file, options)).toContain("Office sample 中文");
});

test("a later read sees updated content when a caller reuses a mutable byte buffer", async () => {
  const makeDocument = (text: string) => zipSync({
    "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`),
  }, { level: 0 });
  const original = makeDocument("Alpha sample 中文");
  const updated = makeDocument("Bravo sample 中文");
  expect(updated.byteLength).toBe(original.byteLength);

  const bytes = new Uint8Array(original);
  expect(await readOfficeDocumentBytes(bytes, ".docx", options)).toContain("Alpha sample 中文");
  bytes.set(updated);
  expect(await readOfficeDocumentBytes(bytes, ".docx", options)).toContain("Bravo sample 中文");
});

test("reads OpenDocument text with headings, inline spans, spaces, and safe entity handling", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE office:document-content [<!ENTITY external SYSTEM "file:///should-not-be-read">]>
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
      <office:body><office:text>
        <text:h text:outline-level="1">Design &amp; review</text:h>
        <text:p>Read <text:span>ODF</text:span><text:s text:c="2"/>files. &external;</text:p>
      </office:text></office:body>
    </office:document-content>`;
  const bytes = zipSync({ "content.xml": strToU8(xml) });
  const odt = await temporaryFile("notes.odt", bytes);
  const odp = await temporaryFile("slides.odp", bytes);

  expect(isOfficeDocument(odt)).toBe(true);
  expect(isOfficeDocument(odp)).toBe(true);
  const text = await readOfficeDocument(odt, options);
  expect(text).toContain("# Design & review");
  expect(text).toContain("Read ODF  files. &external;");
});

test("extracts text from a PowerPoint slide", async () => {
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const p = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const a = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const xml = {
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    "ppt/presentation.xml": `<p:presentation xmlns:p="${p}" xmlns:r="${rel}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/slide" Target="slides/slide1.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4000000" cy="1000000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Slide sample</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  };
  const bytes = zipSync(Object.fromEntries(Object.entries(xml).map(([key, value]) => [key, strToU8(value)])));
  const file = await temporaryFile("sample.pptx", bytes);
  expect(await readOfficeDocument(file, options)).toContain("Slide sample");
});

test("rejects malformed Office archives and cancelled reads", async () => {
  const file = await temporaryFile("broken.docx", new Uint8Array([0x50, 0x4b, 0, 1]));
  await expect(readOfficeDocument(file, options)).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(readOfficeDocument(file, { ...options, signal: controller.signal })).rejects.toThrow();
});
