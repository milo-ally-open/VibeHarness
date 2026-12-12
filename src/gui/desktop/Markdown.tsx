import { useMemo, type MouseEvent } from "react";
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

function renderMarkdown(source: string): string {
  const parsed = marked.parse(source, {
    async: false,
    breaks: false,
    gfm: true,
  });
  const safeHtml = DOMPurify.sanitize(parsed);
  const document = new DOMParser().parseFromString(safeHtml, "text/html");

  for (const link of document.querySelectorAll("a")) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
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
    copyButton.setAttribute("aria-label", "复制代码");
    copyButton.title = "复制代码";
    copyButton.textContent = "复制";
    wrapper.append(copyButton);
  }

  return document.body.innerHTML;
}

export function Markdown({ content }: { readonly content: string }) {
  const html = useMemo(() => renderMarkdown(content), [content]);

  async function copyCode(event: MouseEvent<HTMLDivElement>) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const button = target.closest<HTMLButtonElement>("[data-copy-code]");
    if (!button) return;

    const code = button.closest(".mc-mdcode")?.querySelector("code")?.textContent;
    if (!code) return;

    try {
      await navigator.clipboard.writeText(code);
      button.textContent = "已复制";
      window.setTimeout(() => {
        button.textContent = "复制";
      }, 1200);
    } catch {
      button.textContent = "复制失败";
    }
  }

  return (
    <div
      className="mc-markdown"
      onClick={(event) => void copyCode(event)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
