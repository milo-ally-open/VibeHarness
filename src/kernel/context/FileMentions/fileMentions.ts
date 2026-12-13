import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readPdfText } from "../Pdf/pdf.js";
import { estimateTextTokens, fitTextToTokenBudget } from "../Window/tokenBudget.js";
import { sliceLinesForModel } from "../../workspace/Files/lineSlice.js";

const MAX_MENTION_FILES = 8;
const MAX_FILE_BYTES = 2_000_000;
const MAX_TOTAL_TOKENS = 8_000;
const MIN_PER_FILE_TOKENS = 800;
const MAX_PER_FILE_TOKENS = 5_000;
const MAX_LINES_PER_FILE = 400;
const MAX_LINE_CHARS = 4_000;
const MAX_DIRECTORY_ENTRIES = 300;
const MAX_DIRECTORY_DEPTH = 4;
const IGNORED_DIRECTORIES = new Set([".git", ".vibeharness-cache", "node_modules"]);

const mentionPattern = /(?:^|[\s(（,，;；、。])@(?:"([^"]+)"|([^\s@，。；：、！？"'()（）[\]{}<>]+))/g;
const binaryExtensions = new Set([
  ".7z", ".avi", ".bin", ".bmp", ".bz2", ".class", ".db", ".dll", ".doc",
  ".docx", ".exe", ".flac", ".gif", ".gz", ".ico", ".jar", ".jpeg", ".jpg",
  ".m4a", ".mkv", ".mov", ".mp3", ".mp4", ".pdf", ".png", ".ppt", ".pptx",
  ".so", ".sqlite", ".tar", ".tiff", ".wav", ".webm", ".webp", ".woff", ".zip",
]);

export function extractFileMentions(message: string): string[] {
  const mentions: string[] = [];
  for (const match of message.matchAll(mentionPattern)) {
    const quoted = match[1];
    const raw = quoted ?? match[2] ?? "";
    const path = (quoted === undefined ? raw.replace(/[,;:!?]+$/, "") : raw).trim();
    if (path && !mentions.includes(path)) mentions.push(path);
    if (mentions.length >= MAX_MENTION_FILES) break;
  }
  return mentions;
}

export async function buildFileMentionContext(
  workspaceRoot: string,
  message: string,
): Promise<string | undefined> {
  const mentions = extractFileMentions(message);
  if (!mentions.length) return undefined;

  const root = await realpath(resolve(workspaceRoot));
  const sections: string[] = [];
  let usedTokens = estimateTextTokens(
    "The user referenced these workspace files with @mentions. Their bounded contents are preloaded below.",
  );
  const perMentionBudget = Math.max(
    MIN_PER_FILE_TOKENS,
    Math.min(MAX_PER_FILE_TOKENS, Math.floor(MAX_TOTAL_TOKENS / mentions.length)),
  );

  for (const mention of mentions) {
    try {
      const target = await resolveMention(root, mention);
      const info = await stat(target);
      let section: string;
      if (info.isDirectory()) {
        section = await renderDirectory(root, target, mention);
      } else if (info.isFile()) {
        section = await renderFile(target, mention, info.size, perMentionBudget, root);
      } else {
        continue;
      }
      const remaining = MAX_TOTAL_TOKENS - usedTokens;
      if (remaining <= 0) break;
      const bounded = fitTextToTokenBudget(
        section,
        Math.min(perMentionBudget, remaining),
      );
      sections.push(bounded);
      usedTokens += estimateTextTokens(bounded);
    } catch {
      // Missing, unreadable, binary, and out-of-workspace references do not block a turn.
    }
  }

  if (!sections.length) return undefined;
  return [
    "The user referenced these workspace files with @mentions. Their bounded contents are preloaded below.",
    "Use the read tool with an offset to continue when a file preview says it has more lines.",
    ...sections,
  ].join("\n\n");
}

async function resolveMention(root: string, mention: string): Promise<string> {
  if (isAbsolute(mention)) throw new TypeError("File mentions must be workspace-relative.");
  const candidate = resolve(root, mention);
  if (!isWithin(root, candidate)) throw new TypeError("File mention escapes the workspace.");
  const target = await realpath(candidate);
  if (!isWithin(root, target)) throw new TypeError("File mention resolves outside the workspace.");
  return target;
}

async function renderFile(
  target: string,
  mention: string,
  size: number,
  tokenBudget: number,
  cacheRoot: string,
): Promise<string> {
  if (extname(target).toLowerCase() === ".pdf") {
    try {
      const pdf = await readPdfText(target, {
        maxChars: tokenBudget * 4,
        cacheRoot,
      });
      return fitTextToTokenBudget(`@${mention}\n${pdf.output}`, tokenBudget);
    } catch {
      return `@${mention}\nPDF text extraction failed or exceeded the supported size limit.`;
    }
  }

  if (size > MAX_FILE_BYTES || binaryExtensions.has(extname(target).toLowerCase())) {
    return `@${mention}\nAttached non-text file (${size} bytes). `
      + "Use the read tool if this format is supported.";
  }

  const content = await readFile(target, "utf8");
  if (content.slice(0, 4_096).includes("\0")) {
    return `@${mention}\nAttached non-text file (${size} bytes).`;
  }

  const lines = content.split(/\r?\n/);
  const slice = sliceLinesForModel(
    lines.slice(0, MAX_LINES_PER_FILE).map((line, index) => ({
      number: index + 1,
      text: line.slice(0, MAX_LINE_CHARS),
      ...(line.length > MAX_LINE_CHARS ? { truncated: true } : {}),
    })),
    {
      budgetTokens: Math.max(100, tokenBudget - 80),
      startLine: 1,
      totalLines: lines.length,
      maxLines: MAX_LINES_PER_FILE,
      cost: estimateTextTokens,
    },
  );
  return `@${mention}\n${slice.text}`;
}

async function renderDirectory(root: string, directory: string, mention: string): Promise<string> {
  const lines: string[] = [];
  let entries = 0;
  let truncated = false;

  const walk = async (current: string, depth: number, prefix: string): Promise<void> => {
    if (depth > MAX_DIRECTORY_DEPTH) {
      truncated = true;
      return;
    }
    const items = await readdir(current, { withFileTypes: true });
    items.sort((left, right) => Number(right.isDirectory()) - Number(left.isDirectory())
      || left.name.localeCompare(right.name));
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory() && IGNORED_DIRECTORIES.has(item.name)) continue;
      if (entries >= MAX_DIRECTORY_ENTRIES) {
        truncated = true;
        return;
      }
      entries += 1;
      lines.push(`${prefix}${item.name}${item.isDirectory() ? "/" : ""}`);
      if (item.isDirectory()) {
        await walk(join(current, item.name), depth + 1, `${prefix}  `);
      }
    }
  };

  await walk(directory, 0, "");
  if (truncated) lines.push("... directory listing truncated");
  const relativePath = relative(root, directory).split(sep).join("/");
  return `@${mention} (${relativePath || "."}/)\n${lines.join("\n")}`;
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}
