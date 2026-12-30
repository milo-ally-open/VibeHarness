import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readPdfText } from "../Pdf/pdf.js";
import { isOfficeDocument, readOfficeDocument } from "../Documents/officeDocument.js";
import { estimateTextTokens, fitTextToTokenBudget } from "../Window/tokenBudget.js";
import { sliceLinesForModel } from "../../workspace/Files/lineSlice.js";
import {
  buildWorkspaceFolderEntries,
  type WorkspaceFolderEntry,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_MENTION_FILES = 8;
const MAX_FILE_BYTES = 2_000_000;
const MAX_TOTAL_TOKENS = 8_000;
const MIN_PER_FILE_TOKENS = 800;
const MAX_PER_FILE_TOKENS = 5_000;
const MAX_LINES_PER_FILE = 400;
const MAX_LINE_CHARS = 4_000;
const MAX_DIRECTORY_ENTRIES = 300;
const MAX_DIRECTORY_DEPTH = 4;
const IGNORED_DIRECTORIES = new Set([".git", ".vibeharness", ".vibeharness-cache", "node_modules"]);

const mentionPattern = /(?:^|[\s(（,，;；、。])@(?:"((?:\\.|[^"\\])+)"|([^\s@，。；：、！？"'()（）[\]{}<>]+))/g;
const binaryExtensions = new Set([
  ".7z", ".avi", ".avif", ".bin", ".bmp", ".bz2", ".class", ".db", ".dll", ".doc",
  ".docx", ".exe", ".flac", ".gif", ".gz", ".ico", ".jar", ".jpeg", ".jpg",
  ".m4a", ".mkv", ".mov", ".mp3", ".mp4", ".pdf", ".png", ".ppt", ".pptx",
  ".so", ".sqlite", ".tar", ".tif", ".tiff", ".wav", ".webm", ".webp", ".woff", ".zip",
]);
const visualExtensions = new Set([
  ".avif", ".bmp", ".gif", ".ico", ".jpeg", ".jpg", ".png", ".tif", ".tiff", ".webp",
]);

export function extractFileMentions(message: string): string[] {
  const mentions: string[] = [];
  for (const match of message.matchAll(mentionPattern)) {
    const quoted = match[1];
    const raw = quoted ?? match[2] ?? "";
    const path = (quoted === undefined ? raw.replace(/[,;:!?]+$/, "") : decodeQuotedMentionPath(raw)).trim();
    if (path && !mentions.includes(path)) mentions.push(path);
    if (mentions.length >= MAX_MENTION_FILES) break;
  }
  return mentions;
}

function decodeQuotedMentionPath(path: string): string {
  return path.replace(/\\(["\\])/gu, "$1");
}

export async function buildFileMentionContext(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  message: string,
): Promise<string | undefined> {
  const mentions = extractFileMentions(message);
  if (!mentions.length) return undefined;

  const folders = typeof workspaceOrFolders === "string"
    ? buildWorkspaceFolderEntries([workspaceOrFolders])
    : workspaceOrFolders;
  if (!folders.length) return undefined;
  const multiFolder = folders.length > 1;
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
      const resolved = await resolveMentionAcrossFolders(folders, mention);
      if (resolved.ambiguous) {
        sections.push(
          `@${mention}\nAmbiguous reference matching multiple folders (${resolved.ambiguous.join(", ")}). Prefix with @<alias>/${mention}.`,
        );
        continue;
      }
      const { folder, folderRoot, target } = resolved;
      const info = await stat(target);
      let section: string;
      if (info.isDirectory()) {
        section = await renderDirectory(folderRoot, target, mention, multiFolder ? folder.alias : undefined);
      } else if (info.isFile()) {
        section = await renderFile(target, mention, info.size, perMentionBudget);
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
    'Use read with offset to continue text previews. For diagrams, scans, slides or other visual content, use read with modality="image" or "both" and pages when appropriate. Visual previews are not included in the text below.',
    ...sections,
  ].join("\n\n");
}

async function resolveMention(root: string, mention: string): Promise<string> {
  if (isAbsolute(mention)) throw new TypeError("File mentions must be workspace-relative.");
  const canonicalRoot = await realpath(root);
  const candidate = resolve(canonicalRoot, mention);
  if (!isWithin(canonicalRoot, candidate)) throw new TypeError("File mention escapes the workspace.");
  const target = sep !== "\\" && mention.includes("\\")
    ? await resolvePosixMentionPath(canonicalRoot, candidate)
    : await realpath(candidate);
  if (!isWithin(canonicalRoot, target)) throw new TypeError("File mention resolves outside the workspace.");
  return target;
}

async function resolvePosixMentionPath(root: string, candidate: string): Promise<string> {
  const segments = relative(root, candidate).split(sep).filter(Boolean);
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    const info = await lstat(current);
    if (info.isSymbolicLink()) current = await realpath(current);
    if (!isWithin(root, current)) {
      throw new TypeError("File mention resolves outside the workspace.");
    }
  }
  return current;
}

async function resolveMentionAcrossFolders(
  folders: readonly WorkspaceFolderEntry[],
  mention: string,
): Promise<
  | { readonly folder: WorkspaceFolderEntry; readonly folderRoot: string; readonly target: string; readonly ambiguous?: undefined }
  | { readonly ambiguous: readonly string[] }
> {
  if (folders.length === 1) {
    const folder = folders[0]!;
    const folderRoot = await realpath(resolve(folder.path));
    return { folder, folderRoot, target: await resolveMention(folderRoot, mention) };
  }
  const normalized = sep === "\\" ? mention.replace(/\\/g, "/") : mention;
  for (const folder of folders) {
    if (normalized === folder.alias) {
      const folderRoot = await realpath(resolve(folder.path));
      return { folder, folderRoot, target: folderRoot };
    }
    const prefix = `${folder.alias}/`;
    if (normalized.startsWith(prefix)) {
      const folderRoot = await realpath(resolve(folder.path));
      const rest = normalized.slice(prefix.length) || ".";
      return { folder, folderRoot, target: await resolveMention(folderRoot, rest) };
    }
  }
  const matches: Array<{ readonly folder: WorkspaceFolderEntry; readonly folderRoot: string; readonly target: string }> = [];
  for (const folder of folders) {
    try {
      const folderRoot = await realpath(resolve(folder.path));
      const target = await resolveMention(folderRoot, mention);
      matches.push({ folder, folderRoot, target });
    } catch {
      // Not present in this folder.
    }
  }
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) return { ambiguous: matches.map((m) => m.folder.alias) };
  throw new TypeError("File mention was not found in any workspace folder.");
}

async function renderFile(
  target: string,
  mention: string,
  size: number,
  tokenBudget: number,
): Promise<string> {
  if (isOfficeDocument(target)) {
    try {
      const text = await readOfficeDocument(target, {
        offset: 1, limit: MAX_LINES_PER_FILE, budgetTokens: Math.max(100, tokenBudget - 80),
        maxChars: tokenBudget * 4,
      });
      return fitTextToTokenBudget(`@${mention}\n${text}`, tokenBudget);
    } catch {
      return `@${mention}\nOffice document extraction failed or exceeded the supported limits. Use read for details.`;
    }
  }
  if (extname(target).toLowerCase() === ".pdf") {
    try {
      const pdf = await readPdfText(target, {
        maxChars: tokenBudget * 4,
      });
      return fitTextToTokenBudget(`@${mention}\n${pdf.output}`, tokenBudget);
    } catch {
      return `@${mention}\nPDF text extraction failed or exceeded the supported size limit.`;
    }
  }

  if (visualExtensions.has(extname(target).toLowerCase())) {
    return `@${mention}\nImage file (${size} bytes). Use read with modality="image" to inspect it, or modality="both" for pixels plus any available text.`;
  }

  if ([".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".mpeg", ".mpg"].includes(extname(target).toLowerCase())) {
    return `@${mention}\nVideo file (${size} bytes). Use read for a storyboard or read_video for exact timestamps.`;
  }
  if ([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma"].includes(extname(target).toLowerCase())) {
    return `@${mention}\nAudio file (${size} bytes). Use read for local audio metadata; transcription requires a separate tool.`;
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

async function renderDirectory(
  root: string,
  directory: string,
  mention: string,
  folderAlias?: string,
): Promise<string> {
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
  const displayPath = folderAlias
    ? (relativePath ? `${folderAlias}/${relativePath}` : folderAlias)
    : (relativePath || ".");
  return `@${mention} (${displayPath}/)\n${lines.join("\n")}`;
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}
