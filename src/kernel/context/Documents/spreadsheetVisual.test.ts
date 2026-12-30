import { expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { readOfficeImagesBytes } from "./officeVisual.js";
import { spreadsheetImageNames } from "./spreadsheetVisual.js";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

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

function odsWorkbook(content: string, pictures: Readonly<Record<string, Uint8Array>> = {}): Uint8Array {
  return zipSync({
    mimetype: strToU8("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": strToU8(content),
    ...pictures,
  });
}

test("spreadsheet visuals follow only the selected sheet's local drawing relationships", () => {
  const bytes = workbook();
  expect([...spreadsheetImageNames(bytes)!]).toEqual(["xl/media/image1.png"]);
  expect([...spreadsheetImageNames(bytes, "First & Main")!]).toEqual(["xl/media/image1.png"]);
  expect([...spreadsheetImageNames(bytes, "Second")!]).toEqual(["xl/media/image2.png"]);
  expect([...spreadsheetImageNames(bytes, "Missing")!]).toEqual([]);
  expect(spreadsheetImageNames(new Uint8Array([1, 2, 3]))).toBeUndefined();
});

test("ODS visuals follow only the selected sheet's local Pictures references", async () => {
  const bytes = odsWorkbook(`
    <office:document-content>
      <office:body><office:spreadsheet>
        <table:table table:name="First &amp; Main">
          <table:table-row><table:table-cell>
            <draw:frame><draw:image xlink:href="Pictures/first.png"/></draw:frame>
          </table:table-cell></table:table-row>
        </table:table>
        <table:table table:name="Second">
          <table:table-row><table:table-cell>
            <draw:frame><draw:image xlink:href="./Pictures/second.png"/></draw:frame>
          </table:table-cell></table:table-row>
        </table:table>
      </office:spreadsheet></office:body>
    </office:document-content>
  `, {
    "Pictures/first.png": ONE_PIXEL_PNG,
    "Pictures/second.png": ONE_PIXEL_PNG,
  });

  expect([...spreadsheetImageNames(bytes)!]).toEqual(["Pictures/first.png"]);
  expect([...spreadsheetImageNames(bytes, "First & Main")!]).toEqual(["Pictures/first.png"]);
  expect([...spreadsheetImageNames(bytes, "Second")!]).toEqual(["Pictures/second.png"]);
  expect([...spreadsheetImageNames(bytes, "Missing")!]).toEqual([]);

  const selectedNames = spreadsheetImageNames(bytes, "Second");
  const selected = await readOfficeImagesBytes(bytes, undefined, 8, selectedNames);
  expect(selected.images.map((image) => image.label)).toEqual(["Pictures/second.png"]);
  expect(selected.images.map((image) => image.label)).not.toContain("Pictures/first.png");
});

test("ODS visual references ignore external and unsafe paths and tolerate missing or malformed pictures", async () => {
  const bytes = odsWorkbook(`
    <office:document-content><office:body><office:spreadsheet>
      <table:table table:name="Sheet">
        <draw:image xlink:href="https://example.invalid/remote.png"/>
        <draw:image xlink:href="../Pictures/outside.png"/>
        <draw:image xlink:href="Pictures/%GG.png"/>
        <draw:image xlink:href="Pictures/missing.png"/>
      </table:table>
    </office:spreadsheet></office:body></office:document-content>
  `);
  const names = spreadsheetImageNames(bytes, "Sheet");
  expect([...names!]).toEqual(["Pictures/missing.png"]);
  await expect(readOfficeImagesBytes(bytes, undefined, 8, names)).resolves.toEqual({ images: [], skipped: 0 });

  const malformed = odsWorkbook('<office:document-content><table:table table:name="Sheet"><draw:image xlink:href="Pictures/missing.png"/>', {
    "Pictures/missing.png": ONE_PIXEL_PNG,
  });
  expect([...spreadsheetImageNames(malformed, "Sheet")!]).toEqual([]);
  await expect(readOfficeImagesBytes(malformed, undefined, 8, spreadsheetImageNames(malformed, "Sheet")))
    .resolves.toEqual({ images: [], skipped: 0 });
});
