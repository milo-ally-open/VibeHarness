import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hasAttachmentStorageHeadroom,
  MIN_ATTACHMENT_FREE_SPACE_BYTES,
  saveWorkspaceAttachment,
} from "./workspaceAttachments.js";

const roots: string[] = [];
async function root() {
  const path = await mkdtemp(join(tmpdir(), "vibeharness-attachment-"));
  roots.push(path);
  return path;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

test("stores independent attachments and excludes them from Git", async () => {
  const path = await root();
  const bytes = Buffer.from([0, 1, 2, 255]);
  const first = await saveWorkspaceAttachment(path, "数据.xlsx", bytes.toString("base64"));
  const second = await saveWorkspaceAttachment(path, "数据.xlsx", bytes.toString("base64"));
  expect(first.path).not.toBe(second.path);
  expect(await readFile(join(path, first.path))).toEqual(bytes);
  expect(await readFile(join(path, ".vibeharness", "attachments", ".gitignore"), "utf8")).toBe("*\n");
});

test("attachment uploads preserve the one GiB free-space reserve", () => {
  expect(hasAttachmentStorageHeadroom(MIN_ATTACHMENT_FREE_SPACE_BYTES + 100, 100)).toBe(true);
  expect(hasAttachmentStorageHeadroom(MIN_ATTACHMENT_FREE_SPACE_BYTES + 99, 100)).toBe(false);
  expect(hasAttachmentStorageHeadroom(Number.NaN, 0)).toBe(false);
});

test("rejects traversal, invalid encodings, and Windows device names", async () => {
  const path = await root();
  for (const name of ["../secret", "..\\secret", "CON.txt", "bad\"name", "..", "trailing."]) {
    await expect(saveWorkspaceAttachment(path, name, "YQ==")).rejects.toThrow("Invalid attachment filename");
  }
  await expect(saveWorkspaceAttachment(path, "file.txt", "!!!!")).rejects.toThrow("base64");
  await expect(saveWorkspaceAttachment(path, "file.txt", "YR==")).rejects.toThrow("base64");
});

test("does not follow a redirected attachment directory", async () => {
  const path = await root();
  const outside = await root();
  try { await symlink(outside, join(path, ".vibeharness"), "junction"); }
  catch (error) {
    if (error instanceof Error && "code" in error && ["EPERM", "EACCES"].includes(String(error.code))) return;
    throw error;
  }
  await expect(saveWorkspaceAttachment(path, "file.txt", "YQ==")).rejects.toThrow("inside the workspace");
});
