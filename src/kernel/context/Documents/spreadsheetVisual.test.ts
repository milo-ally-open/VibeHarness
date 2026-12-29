import { expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { spreadsheetImageNames } from "./spreadsheetVisual.js";

function workbook(): Uint8Array {
  const rel = (id: string, type: string, target: string, external = false) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"${external ? ' TargetMode="External"' : ""}/>`;
  const rels = (...items: string[]) => `<Relationships>${items.join("")}</Relationships>`;
  const parts: Record<string, string> = {
    "xl/workbook.xml": '<workbook><sheets><sheet name="First &amp; Main" r:id="rId1"/><sheet name="Second" r:id="rId2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": rels(rel("rId1", "worksheet", "worksheets/sheet1.xml"), rel("rId2", "worksheet", "worksheets/sheet2.xml")),
    "xl/worksheets/_rels/sheet1.xml.rels": rels(rel("rId1", "drawing", "../drawings/drawing1.xml")),
    "xl/worksheets/_rels/sheet2.xml.rels": rels(rel("rId1", "drawing", "/xl/drawings/drawing2.xml")),
    "xl/drawings/_rels/drawing1.xml.rels": rels(rel("rId1", "image", "../media/image1.png"), rel("rId2", "image", "https://example.com/remote.png", true), rel("rId3", "image", "../../../secret.png")),
    "xl/drawings/_rels/drawing2.xml.rels": rels(rel("rId1", "image", "../media/image2.png")),
  };
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(text)])));
}

test("spreadsheet visuals follow only the selected sheet's local drawing relationships", () => {
  const bytes = workbook();
  expect([...spreadsheetImageNames(bytes)!]).toEqual(["xl/media/image1.png"]);
  expect([...spreadsheetImageNames(bytes, "First & Main")!]).toEqual(["xl/media/image1.png"]);
  expect([...spreadsheetImageNames(bytes, "Second")!]).toEqual(["xl/media/image2.png"]);
  expect([...spreadsheetImageNames(bytes, "Missing")!]).toEqual([]);
  expect(spreadsheetImageNames(new Uint8Array([1, 2, 3]))).toBeUndefined();
});
