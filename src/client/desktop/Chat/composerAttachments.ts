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

export function isComposerImage(file: File): boolean {
  return ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type);
}

export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;

export function attachmentReferences(attachments: readonly ComposerAttachment[]): string {
  return attachments.map(({ path }) => `@"${path}"`).join(" ");
}

export async function readAttachmentData(file: File): Promise<string> {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new RangeError("Attachment exceeds the 16 MiB limit.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
