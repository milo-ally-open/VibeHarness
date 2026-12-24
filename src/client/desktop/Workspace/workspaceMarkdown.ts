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

export function resolveMarkdownAssetPath(documentPath: string, source: string): string | null {
  const withoutFragment = source.split("#", 1)[0] ?? "";
  const withoutQuery = withoutFragment.split("?", 1)[0] ?? "";
  let decoded: string;
  try { decoded = decodeURI(withoutQuery); }
  catch { decoded = withoutQuery; }
  if (!decoded || /^(?:[a-z]+:|\/\/)/i.test(decoded)) return null;
  const base = decoded.startsWith("/") ? [] : documentPath.replace(/\\/g, "/").split("/").slice(0, -1);
  const parts = [...base, ...decoded.replace(/^\/+/, "").split("/")];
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
