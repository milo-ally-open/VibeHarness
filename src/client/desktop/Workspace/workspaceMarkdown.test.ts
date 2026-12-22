import { expect, test } from "bun:test";
import { resolveMarkdownAssetPath } from "./workspaceMarkdown.js";

test("markdown assets resolve relative to the document without leaving the workspace", () => {
  expect(resolveMarkdownAssetPath("docs/guide.md", "../images/example.png")).toBe("images/example.png");
  expect(resolveMarkdownAssetPath("docs/guide.md", "./images/example.png#preview")).toBe("docs/images/example.png");
  expect(resolveMarkdownAssetPath("guide.md", "../../outside.png")).toBeNull();
  expect(resolveMarkdownAssetPath("guide.md", "https://example.com/image.png")).toBeNull();
});
