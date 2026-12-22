import { expect, test } from "bun:test";
import { csvToTsv, tsvToCsv } from "./workspaceSpreadsheetFormat.js";

test("TSV can round-trip through the spreadsheet editor CSV bridge", () => {
  const source = new TextEncoder().encode('name\tdescription\r\n"one\ttwo"\t"line 1\nline 2"\r\nquote\t"say ""hi"""');
  const csv = new TextDecoder().decode(tsvToCsv(source));
  expect(csv).toBe('name,description\none\ttwo,"line 1\nline 2"\nquote,"say ""hi"""');
  expect(new TextDecoder().decode(csvToTsv(new TextEncoder().encode(csv))))
    .toBe('name\tdescription\n"one\ttwo"\t"line 1\nline 2"\nquote\t"say ""hi"""');
});
