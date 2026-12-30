import { expect, test } from "bun:test";
import { attachmentReferences, binaryAttachmentUrl, composerImageMime, createPendingComposerFiles, isInlineComposerImage, MAX_INLINE_IMAGE_BYTES } from "./composerAttachments.js";
import { deleteComposerMention, escapeQuotedMentionPath, findMentionStart, mentionHighlight, needsQuotedMention, splitComposerMentions } from "./workspaceMention.js";

test("file attachments retain workspace paths with spaces and multiple folders", async () => {
  expect(attachmentReferences([{ name: "a", path: "docs/a b.pdf" }, { name: "b", path: "other/b.txt" }]))
    .toBe('@"docs/a b.pdf" @"other/b.txt"');
  const url = new URL(binaryAttachmentUrl("数据 & notes.xlsx", "folder 1"), "http://localhost");
  expect(url.searchParams.get("name")).toBe("数据 & notes.xlsx");
  expect(url.searchParams.get("folder")).toBe("folder 1");
});

test("mention highlighting follows fuzzy matches across a path", () => {
  const parts = mentionHighlight("src/Workspace/file.ts", "wfts");
  expect(parts.map((part) => part.text).join("")).toBe("src/Workspace/file.ts");
  expect(parts.filter((part) => part.matched).map((part) => part.text).join("")).toBe("Wfts");
});

test("quotes paths that cannot be represented as bare mentions", () => {
  expect(needsQuotedMention("src/@types/index.ts")).toBe(true);
  expect(needsQuotedMention("docs/说明（最终版）.pdf")).toBe(true);
  expect(needsQuotedMention("src/main.ts")).toBe(false);
  const quoted = 'review @"src/@types/node';
  expect(findMentionStart(quoted, quoted.length)).toBe(7);
});

test("escapes quotes and backslashes inside a workspace mention path", () => {
  const path = String.raw`docs/a"b\\c.md`;
  const mention = `@"${escapeQuotedMentionPath(path)}"`;
  expect(mention).toBe(String.raw`@"docs/a\"b\\\\c.md"`);
  expect(attachmentReferences([{ name: "quoted", path: 'docs/a"b.txt' }]))
    .toBe(String.raw`@"docs/a\"b.txt"`);
  expect(findMentionStart(`${mention} @"unfinished`, `${mention} @"unfinished`.length)).toBe(mention.length + 1);
});

test("images without MIME are recognized and large images use the file upload path", () => {
  const image = new File(["data"], "PHOTO.PNG");
  expect(composerImageMime(image)).toBe("image/png");
  expect(isInlineComposerImage(image)).toBe(true);
  expect(isInlineComposerImage({ name: "photo.png", type: "image/png", size: MAX_INLINE_IMAGE_BYTES + 1 } as File)).toBe(false);
});

test("selected files have immediate independent pending entries", () => {
  const files = [new File(["data"], "sheet.xlsx"), new File(["image"], "photo.png", { type: "image/png" })];
  const pending = createPendingComposerFiles(files);
  expect(pending.map(({ file, status }) => [file.name, status])).toEqual([
    ["sheet.xlsx", "loading"], ["photo.png", "loading"],
  ]);
  expect(pending[0]!.id).not.toBe(pending[1]!.id);
  expect(isInlineComposerImage(files[0]!)).toBe(false);
  expect(isInlineComposerImage(files[1]!)).toBe(true);
});

test("selected mentions render as separate parts and delete atomically", () => {
  const text = 'Compare @src/a.py and @"docs/a b.xlsx" next';
  const references = ["@src/a.py", '@"docs/a b.xlsx"'];
  const parts = splitComposerMentions(text, references);
  expect(parts.map((part) => part.text).join("")).toBe(text);
  expect(parts.filter((part) => part.reference).map((part) => part.text)).toEqual(references);
  const caret = text.indexOf(" and");
  expect(deleteComposerMention(text, references, caret + 1, "Backspace")).toEqual({
    text: 'Compare and @"docs/a b.xlsx" next', caret: 8,
  });
  expect(deleteComposerMention(text, references, text.indexOf('@"'), "Delete")?.text).toBe("Compare @src/a.py and next");
  expect(splitComposerMentions("@src/a.pyx", references).some((part) => part.reference)).toBe(false);
});
