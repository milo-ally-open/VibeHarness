import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rmdir, statfs, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { basename, join, relative, isAbsolute, sep } from "node:path";

export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
export const MAX_ATTACHMENT_REQUEST_BYTES = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4096;
export const MAX_STREAM_ATTACHMENT_BYTES = 512 * 1024 * 1024;
export const MIN_ATTACHMENT_FREE_SPACE_BYTES = 1024 * 1024 * 1024;

export function hasAttachmentStorageHeadroom(availableBytes: number, incomingBytes: number): boolean {
  return Number.isFinite(availableBytes) && availableBytes >= MIN_ATTACHMENT_FREE_SPACE_BYTES + Math.max(0, incomingBytes);
}

async function assertAttachmentStorageHeadroom(root: string, incomingBytes: number): Promise<void> {
  let availableBytes: number;
  try {
    const usage = await statfs(root);
    availableBytes = usage.bavail * usage.bsize;
  } catch {
    throw new RangeError("Upload canceled because available workspace disk space could not be checked.");
  }
  if (!hasAttachmentStorageHeadroom(availableBytes, incomingBytes)) {
    throw new RangeError("Upload canceled to keep at least 1 GiB free on the workspace drive. Free disk space and retry.");
  }
}

function validateAttachmentName(name: string) {
  if (!name || name !== basename(name) || /[\\/\x00-\x1f<>:"|?*]/.test(name)
    || name === "." || name === ".." || /[. ]$/.test(name) || name.length > 160
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new TypeError("Invalid attachment filename.");
  }
}

/** Store an attachment under the selected workspace without exposing it to Git. */
export async function saveWorkspaceAttachment(root: string, name: string, data: string) {
  validateAttachmentName(name);
  if (data.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) {
    throw new RangeError("Attachment exceeds the 16 MiB limit.");
  }
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new TypeError("Attachment content must be valid base64.");
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new RangeError("Attachment exceeds the 16 MiB limit.");
  if (bytes.toString("base64") !== data) throw new TypeError("Attachment content must be valid base64.");

  await assertAttachmentStorageHeadroom(root, bytes.length);
  const { path, destination } = await createAttachmentDirectory(root);
  await writeFile(join(destination, name), bytes, { flag: "wx" });
  return { path: `${path}/${name}`, name };
}

async function createAttachmentDirectory(root: string) {
  const canonicalRoot = await realpath(root);
  let directory = canonicalRoot;
  for (const part of [".vibeharness", "attachments"]) {
    directory = join(directory, part);
    await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const info = await lstat(directory);
    const canonical = await realpath(directory);
    const rel = relative(canonicalRoot, canonical);
    if (!info.isDirectory() || info.isSymbolicLink() || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
      throw new Error("Attachment directory must be inside the workspace.");
    }
  }
  // A nested ignore file keeps uploads out of repositories that do not ignore .vibeharness.
  await writeFile(join(directory, ".gitignore"), "*\n", { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const id = randomUUID();
  const destination = join(directory, id);
  await mkdir(destination);
  return { path: `.vibeharness/attachments/${id}`, destination };
}

/** Stream binary uploads to disk without allocating a base64 copy of the file. */
export async function streamWorkspaceAttachment(root: string, name: string, request: IncomingMessage) {
  validateAttachmentName(name);
  const declared = request.headers["content-length"];
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_STREAM_ATTACHMENT_BYTES)) {
    throw new RangeError("Attachment exceeds the 512 MiB limit.");
  }
  await assertAttachmentStorageHeadroom(root, declared ? Number(declared) : MAX_STREAM_ATTACHMENT_BYTES);
  const { path, destination } = await createAttachmentDirectory(root);
  const target = join(destination, name);
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(target, "wx");
    let size = 0;
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_STREAM_ATTACHMENT_BYTES) throw new RangeError("Attachment exceeds the 512 MiB limit.");
      await file.writeFile(bytes);
    }
    await file.close();
    file = undefined;
    return { path: `${path}/${name}`, name };
  } catch (error) {
    await file?.close().catch(() => undefined);
    await unlink(target).catch(() => undefined);
    await rmdir(destination).catch(() => undefined);
    throw error;
  }
}
