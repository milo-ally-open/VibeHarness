import { expect, test } from "bun:test";
import { attachmentReferences, createPendingComposerFiles, isComposerImage, MAX_ATTACHMENT_BYTES, readAttachmentData } from "./composerAttachments.js";
import { deleteComposerMention, mentionHighlight, splitComposerMentions } from "./workspaceMention.js";

test("file attachments retain workspace paths with spaces and multiple folders", async () => {
  expect(attachmentReferences([{ name: "a", path: "docs/a b.pdf" }, { name: "b", path: "other/b.txt" }]))
    .toBe('@"docs/a b.pdf" @"other/b.txt"');
  expect(await readAttachmentData(new File(["hello"], "hello.txt"))).toBe("aGVsbG8=");
});

test("mention highlighting follows fuzzy matches across a path", () => {
  const parts = mentionHighlight("src/Workspace/file.ts", "wfts");
  expect(parts.map((part) => part.text).join("")).toBe("src/Workspace/file.ts");
  expect(parts.filter((part) => part.matched).map((part) => part.text).join("")).toBe("Wfts");
});

test("oversized attachments are rejected before reading their contents", async () => {
  let read = false;
  const file = {
    size: MAX_ATTACHMENT_BYTES + 1,
    arrayBuffer: async () => { read = true; return new ArrayBuffer(0); },
  } as File;
  await expect(readAttachmentData(file)).rejects.toThrow("16 MiB");
  expect(read).toBe(false);
});

test("selected files have immediate independent pending entries", () => {
  const files = [new File(["data"], "sheet.xlsx"), new File(["image"], "photo.png", { type: "image/png" })];
  const pending = createPendingComposerFiles(files);
  expect(pending.map(({ file, status }) => [file.name, status])).toEqual([
    ["sheet.xlsx", "loading"], ["photo.png", "loading"],
  ]);
  expect(pending[0]!.id).not.toBe(pending[1]!.id);
  expect(isComposerImage(files[0]!)).toBe(false);
  expect(isComposerImage(files[1]!)).toBe(true);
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
