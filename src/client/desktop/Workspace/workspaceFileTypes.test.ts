import { expect, test } from "bun:test";
import { extensionOf, fileNameOf, fileTypeOf } from "./workspaceFileTypes.js";

test("workspace file types resolve filenames across slash styles", () => {
  expect(fileNameOf("src/island/IslandApp.tsx")).toBe("IslandApp.tsx");
  expect(fileNameOf("D:\\VibeHarness\\src\\island\\island.css")).toBe("island.css");
  expect(extensionOf("IslandApp.TSX")).toBe("tsx");
  expect(extensionOf(".gitignore")).toBe("");
});

test("workspace file icons distinguish source, config, and documentation types", () => {
  expect(fileTypeOf("src/App.tsx").key).toBe("react");
  expect(fileTypeOf("src/task.py").key).toBe("python");
  expect(fileTypeOf("docs/guide.docx").key).toBe("document");
  expect(fileTypeOf("data/report.xlsx").key).toBe("spreadsheet");
  expect(fileTypeOf("src/theme.css").key).toBe("css");
  expect(fileTypeOf("package.json").key).toBe("json");
  expect(fileTypeOf("README.md").key).toBe("markdown");
  expect(fileTypeOf("books/budget.xlsb").key).toBe("spreadsheet");
  expect(fileTypeOf("books/budget.csv.gz").key).toBe("spreadsheet");
  expect(fileTypeOf("books/template.xlt").key).toBe("spreadsheet");
  expect(fileTypeOf("books/template.xltm").key).toBe("spreadsheet");
  expect(fileTypeOf("books/addin.xlam").key).toBe("spreadsheet");
  expect(fileTypeOf("books/budget.ods").key).toBe("spreadsheet");
  expect(fileTypeOf("docs/notes.fodt").key).toBe("document");
  expect(fileTypeOf("slides/brief.fodp").key).toBe("presentation");
  expect(fileTypeOf("Dockerfile.dev").key).toBe("docker");
  expect(fileTypeOf(".gitignore").key).toBe("git");
});

test("unknown workspace file types use a readable fallback tint", () => {
  const unknown = fileTypeOf("asset.unknownext");
  expect(unknown.key).toBe("file");
  expect(unknown.tint).toBe("var(--fg-subtle)");
});
