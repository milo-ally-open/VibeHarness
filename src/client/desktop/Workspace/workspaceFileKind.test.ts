import { expect, test } from "bun:test";
import { convertedWorkspaceBinaryPath, isBinaryWorkspaceKind, workspaceFileKind } from "./workspaceFileKind.js";

test("workspace file kinds route editable documents to their lazy editor", () => {
  expect(workspaceFileKind("reports/sales.csv")).toBe("spreadsheet");
  expect(workspaceFileKind("reports/sales.xls")).toBe("spreadsheet");
  expect(workspaceFileKind("reports/sales.xlsx")).toBe("spreadsheet");
  expect(workspaceFileKind("reports/sales.xlsm")).toBe("spreadsheet");
  expect(workspaceFileKind("reports/data.fods")).toBe("spreadsheet");
  expect(workspaceFileKind("notes/plan.md")).toBe("markdown");
  expect(workspaceFileKind("docs/brief.docx")).toBe("word");
  expect(workspaceFileKind("docs/archive.doc")).toBe("legacy-word");
  expect(workspaceFileKind("docs/deck.pptx")).toBe("slides");
  expect(workspaceFileKind("docs/archive.ppt")).toBe("legacy-slides");
  expect(workspaceFileKind("docs/archive.pptm")).toBe("legacy-slides");
  expect(workspaceFileKind("docs/archive.ppsx")).toBe("legacy-slides");
  expect(workspaceFileKind("docs/archive.docm")).toBe("legacy-office");
  expect(workspaceFileKind("docs/notes.odt")).toBe("legacy-office");
  expect(workspaceFileKind("docs/notes.fodt")).toBe("legacy-office");
  expect(workspaceFileKind("docs/sheet.ods")).toBe("legacy-office");
  expect(workspaceFileKind("docs/notes.rtf")).toBe("legacy-office");
  expect(workspaceFileKind("docs/archive.xlsb")).toBe("spreadsheet");
  expect(workspaceFileKind("docs/archive.odp")).toBe("legacy-office");
  expect(workspaceFileKind("docs/slides.fodp")).toBe("legacy-office");
  expect(workspaceFileKind("design/mockup.vsdx")).toBe("legacy-office");
  expect(isBinaryWorkspaceKind(workspaceFileKind("docs/deck.pptx"))).toBe(true);
  expect(workspaceFileKind("src/module.ts")).toBe("text");
});

test("legacy Office edits save beside the original as OOXML", () => {
  expect(convertedWorkspaceBinaryPath("docs/report.doc")).toBe("docs/report.docx");
  expect(convertedWorkspaceBinaryPath("data/sales.xls")).toBe("data/sales.xlsx");
  expect(convertedWorkspaceBinaryPath("data/macros.xlsm")).toBe("data/macros.xlsx");
  expect(convertedWorkspaceBinaryPath("data/template.xltx")).toBe("data/template.xlsx");
  expect(convertedWorkspaceBinaryPath("docs/deck.ppt")).toBe("docs/deck.pptx");
  expect(convertedWorkspaceBinaryPath("docs/deck.pptm")).toBe("docs/deck.pptx");
  expect(convertedWorkspaceBinaryPath("docs/deck.ppsx")).toBe("docs/deck.pptx");
  expect(convertedWorkspaceBinaryPath("data/sheet.fods")).toBe("data/sheet.xlsx");
  expect(convertedWorkspaceBinaryPath("data/archive.xlsb")).toBe("data/archive.xlsx");
  expect(convertedWorkspaceBinaryPath("docs/notes.odt")).toBe("docs/notes.docx");
  expect(convertedWorkspaceBinaryPath("docs/notes.fodt")).toBe("docs/notes.docx");
  expect(convertedWorkspaceBinaryPath("data/sheet.ods")).toBe("data/sheet.xlsx");
  expect(convertedWorkspaceBinaryPath("docs/slides.odp")).toBe("docs/slides.pptx");
  expect(convertedWorkspaceBinaryPath("docs/template.potx")).toBe("docs/template.pptx");
  expect(convertedWorkspaceBinaryPath("docs/report.docx")).toBeNull();
});
