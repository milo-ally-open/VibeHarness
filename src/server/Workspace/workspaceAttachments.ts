import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, join, relative, isAbsolute, sep } from "node:path";

export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
export const MAX_ATTACHMENT_REQUEST_BYTES = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4096;

/** Store an attachment under the selected workspace without exposing it to Git. */
export async function saveWorkspaceAttachment(root: string, name: string, data: string) {
  if (!name || name !== basename(name) || /[\\/\x00-\x1f<>:"|?*]/.test(name)
    || name === "." || name === ".." || /[. ]$/.test(name) || name.length > 160
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new TypeError("Invalid attachment filename.");
  }
  if (data.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) {
    throw new RangeError("Attachment exceeds the 16 MiB limit.");
  }
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new TypeError("Attachment content must be valid base64.");
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new RangeError("Attachment exceeds the 16 MiB limit.");
  if (bytes.toString("base64") !== data) throw new TypeError("Attachment content must be valid base64.");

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
  await writeFile(join(destination, name), bytes, { flag: "wx" });
  return { path: `.vibeharness/attachments/${id}/${name}`, name };
}
