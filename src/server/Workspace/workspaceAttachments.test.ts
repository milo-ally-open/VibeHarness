import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hasAttachmentStorageHeadroom,
  MAX_STREAM_ATTACHMENT_BYTES,
  MIN_ATTACHMENT_FREE_SPACE_BYTES,
  saveWorkspaceAttachment,
  streamWorkspaceAttachment,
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
  execFileSync("git", ["init", "--quiet"], { cwd: path, stdio: "ignore" });
  const bytes = Buffer.from([0, 1, 2, 255]);
  const first = await saveWorkspaceAttachment(path, "数据.xlsx", bytes.toString("base64"));
  const second = await saveWorkspaceAttachment(path, "数据.xlsx", bytes.toString("base64"));
  expect(first.path).not.toBe(second.path);
  expect(await readFile(join(path, first.path))).toEqual(bytes);
  const ignorePath = join(path, ".vibeharness", "attachments", ".gitignore");
  expect(await readFile(ignorePath, "utf8")).toBe("# VibeHarness-managed attachment privacy\n*\n");
  execFileSync("git", ["check-ignore", "--quiet", "--", first.path], { cwd: path, stdio: "ignore" });
  execFileSync("git", ["check-ignore", "--quiet", "--", second.path], { cwd: path, stdio: "ignore" });
});

test("preserves an existing attachment ignore file and appends a final privacy rule", async () => {
  const path = await root();
  const ignorePath = join(path, ".vibeharness", "attachments", ".gitignore");
  await mkdir(join(path, ".vibeharness", "attachments"), { recursive: true });
  await writeFile(ignorePath, "# workspace-specific attachment rules\n!keep-this-rule\n", "utf8");
  execFileSync("git", ["init", "--quiet"], { cwd: path, stdio: "ignore" });

  const attachment = await saveWorkspaceAttachment(path, "private-notes.pdf", Buffer.from("private").toString("base64"));

  expect(await readFile(ignorePath, "utf8")).toBe(
    "# workspace-specific attachment rules\n!keep-this-rule\n# VibeHarness-managed attachment privacy\n*\n",
  );
  execFileSync("git", ["check-ignore", "--quiet", "--", attachment.path], { cwd: path, stdio: "ignore" });
});

test("attachment uploads preserve the one GiB free-space reserve", () => {
  expect(hasAttachmentStorageHeadroom(MIN_ATTACHMENT_FREE_SPACE_BYTES + 100, 100)).toBe(true);
  expect(hasAttachmentStorageHeadroom(MIN_ATTACHMENT_FREE_SPACE_BYTES + 99, 100)).toBe(false);
  expect(hasAttachmentStorageHeadroom(Number.NaN, 0)).toBe(false);
});

test("streams small uploads without a content length and preserves their bytes", async () => {
  const path = await root();
  const expected = Buffer.from([0, 1, 2, 255]);
  const request = {
    headers: {},
    async *[Symbol.asyncIterator]() { yield expected.subarray(0, 2); yield expected.subarray(2); },
  } as unknown as IncomingMessage;

  const attachment = await streamWorkspaceAttachment(path, "data.bin", request);

  expect(await readFile(join(path, attachment.path))).toEqual(expected);
});

test("rejects an oversized declared stream before reading it or creating attachment data", async () => {
  const path = await root();
  let consumed = false;
  const request = {
    headers: { "content-length": String(MAX_STREAM_ATTACHMENT_BYTES + 1) },
    async *[Symbol.asyncIterator]() { consumed = true; yield Buffer.from("too large"); },
  } as unknown as IncomingMessage;

  await expect(streamWorkspaceAttachment(path, "large.bin", request)).rejects.toThrow("512 MiB limit");

  expect(consumed).toBe(false);
  await expect(readdir(join(path, ".vibeharness", "attachments"))).rejects.toThrow();
});

test("removes a partial stream when the request fails", async () => {
  const path = await root();
  const request = {
    headers: {},
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("partial");
      throw new Error("request interrupted");
    },
  } as unknown as IncomingMessage;

  await expect(streamWorkspaceAttachment(path, "partial.bin", request)).rejects.toThrow("request interrupted");

  expect(await readdir(join(path, ".vibeharness", "attachments"))).toEqual([".gitignore"]);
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
