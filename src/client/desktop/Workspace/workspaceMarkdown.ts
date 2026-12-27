import MarkdownIt from "markdown-it";
import texmath from "markdown-it-texmath";
import katex from "katex";
import DOMPurify from "dompurify";

const renderer = new MarkdownIt({ html: true, linkify: true, typographer: true, breaks: false });
renderer.use(texmath, {
  engine: katex,
  delimiters: ["dollars", "brackets", "beg_end"],
  katexOptions: { throwOnError: false, strict: "ignore" },
});

export function renderWorkspaceMarkdown(source: string): string {
  return DOMPurify.sanitize(renderer.render(source), {
    USE_PROFILES: { html: true, mathMl: true, svg: true },
    FORBID_TAGS: ["script", "style", "link", "meta", "base"],
    FORBID_ATTR: ["srcdoc"],
    ALLOW_UNKNOWN_PROTOCOLS: false,
  });
}

export function normalizeMarkdownLineEndings(source: string): string {
  return source.includes("\r") ? source.replace(/\r\n?/g, "\n") : source;
}

export function mutationTouchesMarkdownImages(records: readonly MutationRecord[]): boolean {
  for (const record of records) {
    if (record.type === "attributes") {
      const target = record.target as { readonly tagName?: string; getAttribute?: (name: string) => string | null };
      if (target?.tagName === "IMG") {
        const src = target.getAttribute?.("src") ?? "";
        if (!/^(?:blob:|data:)/i.test(src)) return true;
      }
      continue;
    }
    if (record.type === "childList") {
      for (const node of record.addedNodes) {
        const element = node as { readonly tagName?: string; querySelector?: (selector: string) => unknown };
        if (element?.tagName === "IMG") return true;
        if (typeof element?.querySelector === "function" && element.querySelector("img[src]")) return true;
      }
    }
  }
  return false;
}

export function buildWorkspaceRawUrl(assetPath: string, folderId?: string): string {
  const folderQuery = folderId?.trim() ? `folder=${encodeURIComponent(folderId.trim())}&` : "";
  return `/api/workspace/raw?${folderQuery}path=${encodeURIComponent(assetPath)}`;
}

export function resolveMarkdownAssetPath(documentPath: string, source: string): string | null {
  const trimmed = source.trim();
  const withoutFragment = trimmed.split("#", 1)[0] ?? "";
  const withoutQuery = withoutFragment.split("?", 1)[0] ?? "";
  let decoded: string;
  try { decoded = decodeURI(withoutQuery); }
  catch { decoded = withoutQuery; }
  const normalized = decoded.trim().replace(/\\/g, "/");
  if (!normalized || /^(?:[a-z]+:|\/\/)/i.test(normalized)) return null;
  const base = normalized.startsWith("/") ? [] : documentPath.replace(/\\/g, "/").split("/").slice(0, -1);
  const parts = [...base, ...normalized.replace(/^\/+/, "").split("/")];
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return null;
      stack.pop();
    } else stack.push(part);
  }
  return stack.join("/");
}
