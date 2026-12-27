import { useEffect, useRef, useState } from "react";
import { Crepe, CrepeFeature } from "@milkdown/crepe";
import {
  buildWorkspaceRawUrl,
  mutationTouchesMarkdownImages,
  normalizeMarkdownLineEndings,
  resolveMarkdownAssetPath,
} from "./workspaceMarkdown.js";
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

function isExternalAssetUrl(source: string): boolean {
  return !source || /^(?:https?:|data:|blob:|file:)/i.test(source.trim());
}

export function WorkspaceMarkdownEditor({
  content,
  path,
  workspacePath,
  folderId,
  onChange,
  onSave,
  resolveWorkspaceAssets = true,
  visible = true,
  initialScrollTop = 0,
  onScrollPositionChange,
}: {
  readonly content: string;
  readonly path: string;
  readonly workspacePath: string;
  readonly folderId?: string;
  readonly onChange: (value: string) => void;
  readonly onSave: () => void;
  readonly resolveWorkspaceAssets?: boolean;
  readonly visible?: boolean;
  readonly initialScrollTop?: number;
  readonly onScrollPositionChange?: (scrollTop: number) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Crepe | null>(null);
  const editorReadyRef = useRef(false);
  const contentRef = useRef(content);
  const latestContentRef = useRef(content);
  const pendingExternalContentRef = useRef<string | null>(null);
  const initialScrollTopRef = useRef(initialScrollTop);
  initialScrollTopRef.current = initialScrollTop;
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onScrollPositionChangeRef = useRef(onScrollPositionChange);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onScrollPositionChangeRef.current = onScrollPositionChange;
  const [error, setError] = useState("");
  const assetUrlsRef = useRef(new Set<string>());
  const blobByAssetPathRef = useRef(new Map<string, string>());
  const inflightByAssetPathRef = useRef(new Map<string, Promise<string>>());
  const failedByAssetPathRef = useRef(new Map<string, string>());
  const blobByImageRef = useRef(new WeakMap<HTMLImageElement, string>());
  const sourceByImageRef = useRef(new WeakMap<HTMLImageElement, string>());
  const assetScopeIdRef = useRef(0);

  const resolveAssetUrlRef = useRef<(source: string, forceReload?: boolean) => Promise<string> | string>((source) => source);
  resolveAssetUrlRef.current = (source: string, forceReload = false): Promise<string> | string => {
    if (!resolveWorkspaceAssets || isExternalAssetUrl(source)) return source;
    const assetPath = resolveMarkdownAssetPath(path, source);
    if (!assetPath) return source;
    const cachedBlob = !forceReload ? blobByAssetPathRef.current.get(assetPath) : undefined;
    if (cachedBlob) return cachedBlob;
    const cachedFailure = !forceReload ? failedByAssetPathRef.current.get(assetPath) : undefined;
    if (cachedFailure !== undefined) return Promise.reject(new Error(cachedFailure));
    const existingFlight = inflightByAssetPathRef.current.get(assetPath);
    if (existingFlight) return existingFlight;

    const scopeId = assetScopeIdRef.current;
    const loadAsset = async (): Promise<string> => {
      try {
        const headers = new Headers();
        if (workspacePath.trim()) headers.set("x-vibeharness-workspace", workspacePath);
        const response = await fetch(buildWorkspaceRawUrl(assetPath, folderId), { headers });
        const result = await response.json() as RawFileResponse & { error?: string };
        if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
        if (assetScopeIdRef.current !== scopeId) return source;
        const url = bytesToBlobUrl(result.contentBase64, result.mime);
        const previousBlob = blobByAssetPathRef.current.get(assetPath);
        if (previousBlob && previousBlob !== url) {
          URL.revokeObjectURL(previousBlob);
          assetUrlsRef.current.delete(previousBlob);
        }
        assetUrlsRef.current.add(url);
        blobByAssetPathRef.current.set(assetPath, url);
        failedByAssetPathRef.current.delete(assetPath);
        setError("");
        return url;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        if (assetScopeIdRef.current === scopeId) {
          failedByAssetPathRef.current.set(assetPath, message);
          setError(translate("workspace.imageError", { source, error: message }));
        }
        throw cause;
      }
    };
    const pending = loadAsset();
    inflightByAssetPathRef.current.set(assetPath, pending);
    const clearInflight = () => {
      if (inflightByAssetPathRef.current.get(assetPath) === pending) {
        inflightByAssetPathRef.current.delete(assetPath);
      }
    };
    void pending.then(clearInflight, clearInflight);
    return pending;
  };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let disposed = false;
    editorReadyRef.current = false;
    editorRef.current = null;
    pendingExternalContentRef.current = null;
    contentRef.current = content;
    latestContentRef.current = content;
    const initialNormalized = normalizeMarkdownLineEndings(content);
    const crepe = new Crepe({
      root,
      defaultValue: content,
      preserveSource: true,
      ariaLabel: translate("workspace.markdownAria", { path }),
      features: { [CrepeFeature.Mdx]: path.toLowerCase().endsWith(".mdx") },
      featureConfigs: {
        // Disable prosemirror-virtual-cursor's global selectionchange/offsetWidth reflow loop.
        "cursor": { virtual: false },
        "latex": { katexOptions: { throwOnError: false, strict: "ignore" } },
        "image-block": {
          resizable: true,
          maxWidth: 1200,
          maxHeight: 1000,
          proxyDomURL: (url) => resolveAssetUrlRef.current(url),
        },
      },
    });
    crepe.on((listener) => listener.markdownUpdated((_ctx, markdown, _previous, info) => {
      latestContentRef.current = markdown;
      contentRef.current = markdown;
      if (info.origins.includes("workspace-refresh")) return;
      onChangeRef.current(markdown);
    }));
    const createPromise = crepe.create();
    void createPromise.then(() => {
      if (disposed) return;
      editorRef.current = crepe;
      editorReadyRef.current = true;
      crepe.setReadonly(false);
      const pending = pendingExternalContentRef.current;
      pendingExternalContentRef.current = null;
      if (pending !== null && normalizeMarkdownLineEndings(pending) !== initialNormalized) {
        latestContentRef.current = pending;
        contentRef.current = pending;
        crepe.setMarkdown(pending, { origin: "workspace-refresh" });
      }
      if (initialScrollTopRef.current > 0 && surfaceRef.current) {
        const targetTop = initialScrollTopRef.current;
        window.requestAnimationFrame(() => {
          if (!disposed && surfaceRef.current) {
            surfaceRef.current.scrollTop = targetTop;
          }
        });
      }
      setError("");
    }).catch((cause: unknown) => {
      if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      disposed = true;
      editorReadyRef.current = false;
      editorRef.current = null;
      pendingExternalContentRef.current = null;
      void createPromise.catch(() => undefined).finally(() => {
        void crepe.destroy().catch(() => undefined);
      });
    };
  // The editor instance is tied to the opened file and workspace. Content updates are applied below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, workspacePath, folderId]);

  useEffect(() => {
    if (normalizeMarkdownLineEndings(content) === normalizeMarkdownLineEndings(latestContentRef.current)) return;
    contentRef.current = content;
    latestContentRef.current = content;
    const crepe = editorRef.current;
    if (editorReadyRef.current && crepe) {
      pendingExternalContentRef.current = null;
      crepe.setMarkdown(content, { origin: "workspace-refresh" });
    } else {
      pendingExternalContentRef.current = content;
    }
  }, [content]);

  useEffect(() => {
    assetScopeIdRef.current += 1;
    const urls = assetUrlsRef.current;
    blobByAssetPathRef.current = new Map();
    inflightByAssetPathRef.current = new Map();
    failedByAssetPathRef.current = new Map();
    blobByImageRef.current = new WeakMap();
    sourceByImageRef.current = new WeakMap();
    return () => {
      assetScopeIdRef.current += 1;
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, [path, workspacePath, folderId, resolveWorkspaceAssets]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !resolveWorkspaceAssets || !visible) return;
    let disposed = false;
    let scanFrame = 0;
    const loadImages = (changedPaths = new Set<string>()) => {
      if (disposed) return;
      const blobByImage = blobByImageRef.current;
      const sourceByImage = sourceByImageRef.current;
      for (const image of root.querySelectorAll<HTMLImageElement>("img[src]")) {
        const attributeSource = image.getAttribute("src") ?? "";
        const currentBlob = blobByImage.get(image);
        const source = currentBlob && attributeSource === currentBlob
          ? sourceByImage.get(image) ?? attributeSource
          : attributeSource;
        if (isExternalAssetUrl(source)) continue;
        const assetPath = resolveMarkdownAssetPath(path, source);
        if (!assetPath) continue;
        const forceReload = changedPaths.has(assetPath);
        if (forceReload) {
          failedByAssetPathRef.current.delete(assetPath);
          blobByAssetPathRef.current.delete(assetPath);
        }
        if (blobByImage.has(image) && !forceReload && sourceByImage.get(image) === source) continue;
        sourceByImage.set(image, source);
        void Promise.resolve(resolveAssetUrlRef.current(source, forceReload)).then((url) => {
          if (disposed || sourceByImage.get(image) !== source) return;
          blobByImage.set(image, url);
          if (image.getAttribute("src") !== url) image.src = url;
        }).catch(() => undefined);
      }
    };
    const scheduleScan = () => {
      if (scanFrame || disposed) return;
      scanFrame = window.requestAnimationFrame(() => {
        scanFrame = 0;
        loadImages();
      });
    };
    const observer = new MutationObserver((records) => {
      if (mutationTouchesMarkdownImages(records)) scheduleScan();
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    loadImages();
    const refreshChangedAssets = (event: Event) => {
      const detail = (event as CustomEvent<{ paths?: unknown; prefixedPaths?: unknown }>).detail;
      const rawPaths = [
        ...(Array.isArray(detail?.paths) ? detail.paths : []),
        ...(Array.isArray(detail?.prefixedPaths) ? detail.prefixedPaths : []),
      ];
      const changedPaths = new Set<string>();
      for (const item of rawPaths) {
        if (typeof item !== "string") continue;
        if (folderId && item.startsWith(`${folderId}::`)) {
          changedPaths.add(item.slice(folderId.length + 2));
        } else {
          changedPaths.add(item);
        }
      }
      if (changedPaths.size > 0) loadImages(changedPaths);
    };
    window.addEventListener("vibe-workspace-changed", refreshChangedAssets);
    return () => {
      disposed = true;
      if (scanFrame) window.cancelAnimationFrame(scanFrame);
      observer.disconnect();
      window.removeEventListener("vibe-workspace-changed", refreshChangedAssets);
    };
  }, [path, workspacePath, folderId, resolveWorkspaceAssets, visible]);

  return <div className="workspace-markdown-editor">
    {error && <div className="workspace-markdown-editor__error" role="status">{error}</div>}
    <div
      className="workspace-markdown-editor__surface"
      ref={(node) => {
        rootRef.current = node;
        surfaceRef.current = node;
      }}
      onScroll={(event) => {
        onScrollPositionChangeRef.current?.(event.currentTarget.scrollTop);
      }}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          onSaveRef.current();
        }
      }}
    />
  </div>;
}
