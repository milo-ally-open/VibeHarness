import { expect, test } from "bun:test";
import {
  buildWorkspaceRawUrl,
  mutationTouchesMarkdownImages,
  normalizeMarkdownLineEndings,
  resolveMarkdownAssetPath,
} from "./workspaceMarkdown.js";

test("markdown assets resolve relative to the document without leaving the workspace", () => {
  expect(resolveMarkdownAssetPath("docs/guide.md", "../images/example.png")).toBe("images/example.png");
  expect(resolveMarkdownAssetPath("docs/guide.md", "./images/example.png#preview")).toBe("docs/images/example.png");
  expect(resolveMarkdownAssetPath("README.md", "docs\\figures\\hifunet_backbone_variants.png")).toBe("docs/figures/hifunet_backbone_variants.png");
  expect(resolveMarkdownAssetPath("guide.md", "../../outside.png")).toBeNull();
  expect(resolveMarkdownAssetPath("guide.md", "https://example.com/image.png")).toBeNull();
});

test("buildWorkspaceRawUrl scopes multi-folder asset fetches to the document folder", () => {
  expect(buildWorkspaceRawUrl("docs/figures/arch.png")).toBe("/api/workspace/raw?path=docs%2Ffigures%2Farch.png");
  expect(buildWorkspaceRawUrl("docs/figures/arch.png", "fatigue_detection")).toBe("/api/workspace/raw?folder=fatigue_detection&path=docs%2Ffigures%2Farch.png");
});

test("normalizeMarkdownLineEndings collapses CRLF and CR without disturbing LF", () => {
  expect(normalizeMarkdownLineEndings("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
  expect(normalizeMarkdownLineEndings("plain markdown\nsecond line")).toBe("plain markdown\nsecond line");
});

test("mutationTouchesMarkdownImages ignores plain typing/cursor DOM changes and detects image changes", () => {
  const textSpan = { tagName: "SPAN", querySelector: () => null };
  expect(mutationTouchesMarkdownImages([
    { type: "childList", addedNodes: [textSpan] as unknown as NodeList } as MutationRecord,
  ])).toBe(false);

  const imgNode = { tagName: "IMG", getAttribute: (name: string) => name === "src" ? "./chart.png" : null };
  expect(mutationTouchesMarkdownImages([
    { type: "childList", addedNodes: [imgNode] as unknown as NodeList } as MutationRecord,
  ])).toBe(true);

  const containerWithImg = { tagName: "DIV", querySelector: (selector: string) => selector === "img[src]" ? imgNode : null };
  expect(mutationTouchesMarkdownImages([
    { type: "childList", addedNodes: [containerWithImg] as unknown as NodeList } as MutationRecord,
  ])).toBe(true);

  const resolvedBlobImg = { tagName: "IMG", getAttribute: () => "blob:http://localhost/123" };
  expect(mutationTouchesMarkdownImages([
    { type: "attributes", target: resolvedBlobImg as unknown as Node } as MutationRecord,
  ])).toBe(false);

  expect(mutationTouchesMarkdownImages([
    { type: "attributes", target: imgNode as unknown as Node } as MutationRecord,
  ])).toBe(true);
});
