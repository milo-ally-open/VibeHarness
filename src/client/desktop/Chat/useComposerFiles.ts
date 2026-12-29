import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { ComposerImage } from "./composerImages.js";
import type { ComposerAttachment, PendingComposerFile } from "./composerAttachments.js";

type ComposerFiles = { images: ComposerImage[]; attachments: ComposerAttachment[]; pending: PendingComposerFile[] };
const EMPTY: ComposerFiles = { images: [], attachments: [], pending: [] };

/** Keep unsent files with their conversation, including while an upload is in flight. */
export function useComposerFiles(scope: string) {
  const [filesByScope, setFilesByScope] = useState<Record<string, ComposerFiles>>({});
  const files = filesByScope[scope] ?? EMPTY;
  const setImages: Dispatch<SetStateAction<ComposerImage[]>> = useCallback((action) => {
    setFilesByScope((all) => {
      const current = all[scope] ?? EMPTY;
      const images = typeof action === "function" ? action(current.images) : action;
      return { ...all, [scope]: { ...current, images } };
    });
  }, [scope]);
  const setAttachments: Dispatch<SetStateAction<ComposerAttachment[]>> = useCallback((action) => {
    setFilesByScope((all) => {
      const current = all[scope] ?? EMPTY;
      const attachments = typeof action === "function" ? action(current.attachments) : action;
      return { ...all, [scope]: { ...current, attachments } };
    });
  }, [scope]);
  const updatePending = useCallback((update: (pending: PendingComposerFile[]) => PendingComposerFile[]) => {
    setFilesByScope((all) => {
      const current = all[scope] ?? EMPTY;
      return { ...all, [scope]: { ...current, pending: update(current.pending) } };
    });
  }, [scope]);
  const finishFile = useCallback((id: string, result: { image: ComposerImage } | { attachment: ComposerAttachment }) => {
    setFilesByScope((all) => {
      const current = all[scope] ?? EMPTY;
      if (!current.pending.some((file) => file.id === id)) return all;
      return { ...all, [scope]: {
        pending: current.pending.filter((file) => file.id !== id),
        images: "image" in result ? [...current.images, result.image] : current.images,
        attachments: "attachment" in result ? [...current.attachments, result.attachment] : current.attachments,
      } };
    });
  }, [scope]);
  return { images: files.images, attachments: files.attachments, pending: files.pending,
    setImages, setAttachments, updatePending, finishFile };
}
