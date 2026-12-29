import { expect, test } from "bun:test";
import { attachmentReferences, MAX_ATTACHMENT_BYTES, readAttachmentData } from "./composerAttachments.js";
import { mentionHighlight } from "./workspaceMention.js";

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
