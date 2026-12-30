import { escapeQuotedMentionPath } from "./workspaceMention.js";

export type ComposerAttachment = { readonly name: string; readonly path: string };

export type PendingComposerFile = {
  readonly id: string;
  readonly file: File;
  readonly status: "loading" | "error";
  readonly error?: string;
};

export function createPendingComposerFiles(files: readonly File[]): PendingComposerFile[] {
  return files.map((file) => ({ id: crypto.randomUUID(), file, status: "loading" }));
}

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
};
export const MAX_INLINE_IMAGE_BYTES = 16 * 1024 * 1024;
export const MAX_FILE_ATTACHMENT_BYTES = 512 * 1024 * 1024;

export function composerImageMime(file: File): string | undefined {
  if (Object.values(IMAGE_TYPES).includes(file.type)) return file.type;
  if (file.type && file.type !== "application/octet-stream") return undefined;
  return IMAGE_TYPES[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
}

export function isInlineComposerImage(file: File): boolean {
  return file.size <= MAX_INLINE_IMAGE_BYTES && Boolean(composerImageMime(file));
}

/** Upload files as binary bodies so large documents do not need base64 copies. */
export function binaryAttachmentUrl(name: string, folderId?: string): string {
  const query = new URLSearchParams({ name });
  if (folderId) query.set("folder", folderId);
  return `/api/attachments/binary?${query.toString()}`;
}

export function attachmentReferences(attachments: readonly ComposerAttachment[]): string {
  return attachments.map(({ path }) => `@"${escapeQuotedMentionPath(path)}"`).join(" ");
}
