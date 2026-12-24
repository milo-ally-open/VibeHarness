import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import html from "highlight.js/lib/languages/xml";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import yaml from "highlight.js/lib/languages/yaml";
import { marked } from "marked";
import { splitMarkdownBlocks, splitStreamingMarkdown } from "./streamingMarkdown.js";
import { translate, useLocale } from "../I18n/i18n.js";
import { classifyMediaLink, isMediaPreviewLabel, isOriginalLinkLabel, isQrLabel, preferredQrUrls, safeImageSource, type MediaLink } from "./mediaLinks.js";
import { InlineMediaPreview, MediaPreview } from "./mediaPreview.js";

const languages = {
  bash,
  css,
  diff,
  html,
  javascript,
  json,
  markdown,
  python,
  typescript,
  yaml,
} as const;

for (const [name, language] of Object.entries(languages)) {
  hljs.registerLanguage(name, language);
}

function renderMarkdown(source: string, mediaPreviews = true): string {
  const parsed = marked.parse(source, {
    async: false,
    breaks: false,
    gfm: true,
  });
  const safeHtml = DOMPurify.sanitize(parsed);
  const document = new DOMParser().parseFromString(safeHtml, "text/html");
  if (!mediaPreviews) {
    for (const media of document.querySelectorAll("audio, video, source, svg, iframe")) media.remove();
    for (const image of document.querySelectorAll<HTMLImageElement>("img")) {
      const url = safeImageSource(image.getAttribute("src") ?? "");
      const link = document.createElement(url && /^https?:/i.test(url) && !image.closest("a") ? "a" : "span");
      link.textContent = image.alt || translate("media.openOriginal");
      if (link instanceof HTMLAnchorElement && url) {
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      image.replaceWith(link);
    }
  }
  const preferredQr = preferredQrUrls(source);
  const renderedQr = new Set<string>();

  // An embedded QR image takes precedence over a link to the same payment.
  for (const image of document.querySelectorAll<HTMLImageElement>("img[alt][src]")) {
    if (!isQrLabel(image.alt) || image.closest("a")) continue;
    const url = image.getAttribute("src") ?? "";
    if (!preferredQr.has(url) || renderedQr.has(url)) image.remove();
    else renderedQr.add(url);
  }

  for (const link of document.querySelectorAll("a")) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const label = link.textContent ?? "";
    if (isOriginalLinkLabel(label) || isOriginalLinkLabel(link.getAttribute("aria-label") ?? "")
      || [...link.querySelectorAll("img")].some((image) => isOriginalLinkLabel(image.alt))) {
      // A linked thumbnail is navigation to its source. Keep it as a link.
      const imageLabel = link.querySelector("img")?.alt;
      for (const image of link.querySelectorAll("img")) image.replaceWith(document.createTextNode(""));
      if (!link.textContent?.trim()) link.textContent = imageLabel || translate("media.openOriginal");
      continue;
    }
    const media = mediaPreviews && isMediaPreviewLabel(label) ? classifyMediaLink(link.getAttribute("href") ?? "", label) : undefined;
    if (media) {
      const rawUrl = link.getAttribute("href") ?? "";
      if (isQrLabel(label)) {
        if (!preferredQr.has(rawUrl) || renderedQr.has(rawUrl)) continue;
        renderedQr.add(rawUrl);
      }
      const preview = document.createElement("span");
      preview.dataset.mediaPreview = media.kind;
      preview.dataset.mediaUrl = media.url;
      link.after(preview);
    }
  }

  // Remote product thumbnails and other incidental embeds stay as links.
  for (const image of document.querySelectorAll("img[src]")) {
    const src = safeImageSource(image.getAttribute("src") ?? "");
    const label = image.getAttribute("alt") ?? "";
    const parentLink = image.closest("a");
    if (parentLink) {
      // Linked images are source navigation. Do not load their thumbnails into chat.
      image.replaceWith(document.createTextNode(label || translate("media.openOriginal")));
      continue;
    }
    if (/^https?:/i.test(src ?? "") && !isMediaPreviewLabel(label)) {
      const existingLink = image.closest("a");
      const replacement = document.createElement(existingLink ? "span" : "a");
      replacement.textContent = label || translate("media.openOriginal");
      if (replacement instanceof HTMLAnchorElement && src) {
        replacement.href = src;
        replacement.target = "_blank";
        replacement.rel = "noopener noreferrer";
      }
      image.replaceWith(replacement);
      continue;
    }
    const media = classifyMediaLink(src ?? "", label);
    if (!media || (media.kind !== "audio" && media.kind !== "video")) continue;
    const preview = document.createElement("span");
    preview.dataset.mediaPreview = media.kind;
    preview.dataset.mediaUrl = media.url;
    image.replaceWith(preview);
  }

  for (const code of document.querySelectorAll("pre > code")) {
    const sourceCode = code.textContent ?? "";
    const languageClass = [...code.classList]
      .find((className) => className.startsWith("language-"));
    const language = languageClass?.slice("language-".length);

    if (language && hljs.getLanguage(language)) {
      code.innerHTML = hljs.highlight(sourceCode, { language }).value;
    } else {
      code.textContent = sourceCode;
    }

    const pre = code.parentElement;
    if (!pre || pre.tagName !== "PRE") continue;

    const wrapper = document.createElement("div");
    wrapper.className = "mc-mdcode";
    pre.replaceWith(wrapper);
    wrapper.append(pre);

    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "mc-mdcode__copy";
    copyButton.dataset.copyCode = "";
    copyButton.setAttribute("aria-label", translate("chat.copyCode"));
    copyButton.title = translate("chat.copyCode");
    copyButton.textContent = translate("chat.copy");
    wrapper.append(copyButton);
  }

  return document.body.innerHTML;
}

const stableBlockHtml = new Map<string, string>();

function renderStableBlock(block: string, mediaPreviews: boolean): string {
  const key = `${mediaPreviews ? "preview" : "text"}:${block}`;
  const cached = stableBlockHtml.get(key);
  if (cached !== undefined) {
    stableBlockHtml.delete(key);
    stableBlockHtml.set(key, cached);
    return cached;
  }

  const html = renderMarkdown(block, mediaPreviews);
  stableBlockHtml.set(key, html);
  if (stableBlockHtml.size > 160) {
    const oldest = stableBlockHtml.keys().next().value;
    if (oldest !== undefined) stableBlockHtml.delete(oldest);
  }
  return html;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function Markdown({
  content,
  streaming = false,
  mediaPreviews = true,
}: {
  readonly content: string;
  readonly streaming?: boolean;
  readonly mediaPreviews?: boolean;
}) {
  const locale = useLocale();
  const [media, setMedia] = useState<MediaLink>();
  const closeMedia = useCallback(() => setMedia(undefined), []);
  const rootRef = useRef<HTMLDivElement>(null);
  const [previews, setPreviews] = useState<{ element: HTMLElement; media: MediaLink }[]>([]);
  const parts = useMemo(
    () => streaming && preferredQrUrls(content).size === 0 ? splitStreamingMarkdown(content) : undefined,
    [content, streaming],
  );
  const stableBlocks = useMemo(
    () => parts ? splitMarkdownBlocks(parts.stable).map((block) => renderStableBlock(block, mediaPreviews)) : [],
    [parts, locale, mediaPreviews],
  );
  const tailHtml = useMemo(() => {
    if (!parts) return "";
    if (parts.openFence) {
      const language = parts.openFence.lang
        ? ` class="language-${parts.openFence.lang}"`
        : "";
      return `<pre><code${language}>${escapeHtml(parts.openFence.body)}</code></pre>`;
    }
    return parts.tail ? renderMarkdown(parts.tail, mediaPreviews) : "";
  }, [parts, locale, mediaPreviews]);
  const html = useMemo(
    () => streaming && parts ? "" : renderMarkdown(content, mediaPreviews),
    [content, streaming, parts, locale, mediaPreviews],
  );
  useLayoutEffect(() => {
    const elements = rootRef.current?.querySelectorAll<HTMLElement>("[data-media-preview][data-media-url]") ?? [];
    setPreviews([...elements].flatMap((element) => {
      const kind = element.dataset.mediaPreview;
      const url = safeImageSource(element.dataset.mediaUrl ?? "");
      return url && (kind === "image" || kind === "qr" || kind === "audio" || kind === "video")
        ? [{ element, media: { kind, url } }] : [];
    }));
  }, [html, stableBlocks, tailHtml]);
  const inlinePreviews = previews.map(({ element, media: item }, index) =>
    createPortal(<InlineMediaPreview media={item} onEnlarge={setMedia} />, element, `${index}:${item.url}`));

  async function copyCode(event: MouseEvent<HTMLDivElement>) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (link) {
      const label = link.textContent ?? "";
      if (isOriginalLinkLabel(label) || isOriginalLinkLabel(link.getAttribute("aria-label") ?? "")) return;
      const preview = mediaPreviews && isMediaPreviewLabel(label) ? classifyMediaLink(link.getAttribute("href") ?? "", label) : undefined;
      if (preview && (preview.kind === "image" || preview.kind === "qr")) {
        event.preventDefault();
        setMedia(preview);
        return;
      }
    }
    if (mediaPreviews && target instanceof HTMLImageElement && !target.closest("a")) {
      const src = safeImageSource(target.getAttribute("src") ?? "");
      if (src) {
        event.preventDefault();
        setMedia({ url: src, kind: "image" });
        return;
      }
    }

    const button = target.closest<HTMLButtonElement>("[data-copy-code]");
    if (!button) return;

    const code = button.closest(".mc-mdcode")?.querySelector("code")?.textContent;
    if (!code) return;

    try {
      await navigator.clipboard.writeText(code);
      button.textContent = translate("chat.codeCopied");
      window.setTimeout(() => {
        button.textContent = translate("chat.copy");
      }, 1200);
    } catch {
      button.textContent = translate("chat.copyFailed");
    }
  }

  if (streaming && parts) {
    return <><div ref={rootRef} className="mc-markdown" onClick={(event) => void copyCode(event)}>
      {stableBlocks.map((block, index) => <div
        className="mc-markdown__block"
        key={index}
        dangerouslySetInnerHTML={{ __html: block }}
      />)}
      {tailHtml ? <div
        className="mc-markdown__block"
        dangerouslySetInnerHTML={{ __html: tailHtml }}
      /> : null}
    </div>{inlinePreviews}{media && <MediaPreview key={media.url} media={media} onClose={closeMedia} />}</>;
  }

  return <><div
    ref={rootRef}
    className="mc-markdown"
    onClick={(event) => void copyCode(event)}
    dangerouslySetInnerHTML={{ __html: html }}
  />{inlinePreviews}{media && <MediaPreview key={media.url} media={media} onClose={closeMedia} />}</>;
}
