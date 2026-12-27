import { useEffect, useRef, useState } from "react";
import { Crepe, CrepeFeature } from "@milkdown/crepe";
import { resolveMarkdownAssetPath } from "./workspaceMarkdown.js";
import { translate } from "../I18n/i18n.js";
import "@milkdown/crepe/theme/classic-dark.css";
import "@milkdown/crepe/theme/common/style.css";
import "./workspacePanel.css";

type RawFileResponse = { readonly contentBase64: string; readonly mime: string };

function bytesToBlobUrl(contentBase64: string, mime: string): string {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

export function WorkspaceMarkdownEditor({ content, path, workspacePath, onChange, onSave, resolveWorkspaceAssets = true }: {
  readonly content: string;
  readonly path: string;
  readonly workspacePath: string;
  readonly onChange: (value: string) => void;
  readonly onSave: () => void;
  readonly resolveWorkspaceAssets?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Crepe | null>(null);
  const contentRef = useRef(content);
  const latestContentRef = useRef(content);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  const [error, setError] = useState("");

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let disposed = false;
    const crepe = new Crepe({
      root,
      defaultValue: contentRef.current,
      preserveSource: true,
      ariaLabel: translate("workspace.markdownAria", { path }),
      features: { [CrepeFeature.Mdx]: path.toLowerCase().endsWith(".mdx") },
      featureConfigs: {
        "latex": { katexOptions: { throwOnError: false, strict: "ignore" } },
        "image-block": { resizable: true, maxWidth: 1200, maxHeight: 1000 },
      },
    });
    editorRef.current = crepe;
    crepe.on((listener) => listener.markdownUpdated((_ctx, markdown, _previous, info) => {
      latestContentRef.current = markdown;
      contentRef.current = markdown;
      if (info.origins.includes("workspace-refresh")) return;
      onChangeRef.current(markdown);
    }));
    void crepe.create().then(() => {
      if (disposed) return;
      crepe.setReadonly(false);
      if (crepe.getMarkdown() !== contentRef.current) {
        crepe.setMarkdown(contentRef.current, { origin: "workspace-refresh" });
      }
      setError("");
    }).catch((cause: unknown) => {
      if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      disposed = true;
      editorRef.current = null;
      void crepe.destroy();
    };
  // The editor instance is tied to the opened file. Content updates are applied below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    const crepe = editorRef.current;
    if (content === latestContentRef.current) return;
    contentRef.current = content;
    latestContentRef.current = content;
    if (crepe) crepe.setMarkdown(content, { origin: "workspace-refresh" });
  }, [content]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !resolveWorkspaceAssets) return;
    let disposed = false;
    const urls = new Set<string>();
    const inFlight = new Map<HTMLImageElement, string>();
    const sourceByImage = new Map<HTMLImageElement, string>();
    const blobByImage = new Map<HTMLImageElement, string>();
    const reloadAfterFlight = new Set<HTMLImageElement>();
    const loadImages = (changedPaths = new Set<string>()) => {
      for (const image of root.querySelectorAll<HTMLImageElement>("img[src]")) {
        const attributeSource = image.getAttribute("src") ?? "";
        const currentBlob = blobByImage.get(image);
        const source = currentBlob && attributeSource === currentBlob
          ? sourceByImage.get(image) ?? attributeSource
          : attributeSource;
        if (!source || /^(?:https?:|data:|blob:|file:)/i.test(source)) continue;
        const assetPath = resolveMarkdownAssetPath(path, source);
        if (!assetPath) continue;
        const forceReload = changedPaths.has(assetPath);
        if (blobByImage.has(image) && !forceReload && sourceByImage.get(image) === source) continue;
        if (sourceByImage.get(image) !== source) {
          const previousBlob = blobByImage.get(image);
          if (previousBlob) {
            URL.revokeObjectURL(previousBlob);
            urls.delete(previousBlob);
            blobByImage.delete(image);
          }
          sourceByImage.set(image, source);
        }
        if (inFlight.has(image)) {
          if (forceReload) reloadAfterFlight.add(image);
          continue;
        }
        inFlight.set(image, source);
        void (async () => {
          try {
            const headers = new Headers();
            if (workspacePath.trim()) headers.set("x-vibeharness-workspace", workspacePath);
            const response = await fetch(`/api/workspace/raw?path=${encodeURIComponent(assetPath)}`, { headers });
            const result = await response.json() as RawFileResponse & { error?: string };
            if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
            if (disposed || sourceByImage.get(image) !== source) return;
            const url = bytesToBlobUrl(result.contentBase64, result.mime);
            urls.add(url);
            const previousBlob = blobByImage.get(image);
            if (previousBlob) {
              URL.revokeObjectURL(previousBlob);
              urls.delete(previousBlob);
            }
            blobByImage.set(image, url);
            image.src = url;
          } catch (cause) {
            if (!disposed) setError(translate("workspace.imageError", { source, error: cause instanceof Error ? cause.message : String(cause) }));
          } finally {
            inFlight.delete(image);
            if (reloadAfterFlight.delete(image)) loadImages(new Set([assetPath]));
            else if (!disposed && sourceByImage.get(image) !== source) loadImages();
          }
        })();
      }
    };
    const observer = new MutationObserver(() => loadImages());
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    loadImages();
    const refreshChangedAssets = (event: Event) => {
      const changed = (event as CustomEvent<{ paths?: unknown }>).detail?.paths;
      if (!Array.isArray(changed)) return;
      const changedPaths = new Set(changed.filter((item): item is string => typeof item === "string"));
      if (changedPaths.size > 0) loadImages(changedPaths);
    };
    window.addEventListener("vibe-workspace-changed", refreshChangedAssets);
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("vibe-workspace-changed", refreshChangedAssets);
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [path, workspacePath, resolveWorkspaceAssets]);

  return <div className="workspace-markdown-editor">
    {error && <div className="workspace-markdown-editor__error" role="status">{error}</div>}
    <div className="workspace-markdown-editor__surface" ref={rootRef} onKeyDown={(event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        onSaveRef.current();
      }
    }} />
  </div>;
}
