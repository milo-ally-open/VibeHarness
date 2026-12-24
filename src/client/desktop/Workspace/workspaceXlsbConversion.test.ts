import { expect, test } from "bun:test";
import * as XLSX from "@e965/xlsx";
import { convertXlsbToXlsx } from "./workspaceXlsbConversion.js";

test("XLSB workbooks convert to editable XLSX while keeping sheet values", async () => {
  const source = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet([["Revenue", 42]]), "Summary");
  const xlsb = XLSX.write(source, { bookType: "xlsb", type: "array" });

  const converted = await convertXlsbToXlsx(new Uint8Array(xlsb));
  const reopened = XLSX.read(converted, { type: "array" });

  expect(reopened.SheetNames).toEqual(["Summary"]);
  expect(XLSX.utils.sheet_to_json(reopened.Sheets.Summary!, { header: 1 })).toEqual([["Revenue", 42]]);
});
