import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { ComposerImage } from "./composerImages.js";
import type { ComposerAttachment } from "./composerAttachments.js";

type ComposerFiles = { images: ComposerImage[]; attachments: ComposerAttachment[] };
const EMPTY: ComposerFiles = { images: [], attachments: [] };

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
  return { images: files.images, attachments: files.attachments, setImages, setAttachments };
}
