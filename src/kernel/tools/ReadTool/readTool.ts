import {
  definePlugin,
  ModelProviderToken,
  ToolCatalogToken,
  createNumericToolProgram,
  defineTool,
  type ImageAttachment,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import { recordRead } from "../../context/ReadState/readState.js";
import { MAX_PDF_BYTES, MAX_PDF_PAGES_PER_REQUEST, readPdfTextBytes } from "../../context/Pdf/pdf.js";
import {
  createOfficeDocumentCache,
  isOfficeDocument,
  MAX_DOCUMENT_BYTES,
  readOfficeDocumentBytes,
} from "../../context/Documents/officeDocument.js";
import { inspectVideo } from "../VideoTool/video.js";
import { ModelVisionCache } from "../modelVision.js";
import { readAudioMetadata } from "./audioMetadata.js";
import { mayReadVisuals, READ_MODALITIES, resolveReadModality, type ReadModality } from "./readModality.js";
import { imageDimensions } from "./imageDimensions.js";
import { estimateTextTokens } from "../../context/Window/tokenBudget.js";
import { sliceLinesForModel, type SourceLine } from "../../workspace/Files/lineSlice.js";
import {
  BrowserHostToken,
  createBrowserHostFromEnv,
  type BrowserHostClient,
} from "../../platform/browserHost.js";
import { userSkillReadRoots } from "../../context/Skills/skills.js";
import { toolOutputReadRoots } from "../../context/ToolOutput/toolOutput.js";
import { ExtensionSkillRootsToken } from "../../extensions/Runtime/extensionHost.js";
import {
  resolveFolderPathTarget,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
  type WorkspaceFolderEntry,
} from "../../workspace/Folders/workspaceFolders.js";

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
  homeDirectory: z.string().min(1).optional(),
  builtinSkillsDirectory: z.string().min(1).optional(),
});

const DEFAULT_READ_LINES = 400;
const MAX_READ_LINES = 800;
const MAX_READ_OUTPUT_CHARS = 24_000;
export const MAX_READ_OUTPUT_TOKENS = 6_000;
const MAX_READ_LINE_CHARS = 4_000;
const TRUNCATED_LINE_MARKER = " ... [line truncated]";
const PDF_READ_CONTINUATION_PREFIX = "pdf-read-v1.";
const MAX_READ_CONTINUATION_CHARS = 256;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1_568;
const IMAGE_MIME_BY_EXT: Readonly<Record<string, ImageAttachment["mimeType"]>> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
};
const NORMALIZE_IMAGE_EXTENSIONS = new Set([".avif", ".bmp", ".ico", ".tif", ".tiff"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".mpeg", ".mpg"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma"]);

export function isMediaFile(path: string): boolean {
  const extension = extname(path).toLowerCase();
  return VIDEO_EXTENSIONS.has(extension) || AUDIO_EXTENSIONS.has(extension);
}

const readInputObjectSchema = z.object({
  path: z.string().min(1),
  folder: z.string().trim().min(1).optional(),
  offset: z.number().int().min(1).optional().describe("First text line or spreadsheet row, starting at 1. PDF page selection uses pages."),
  limit: z.number().int().min(1).max(MAX_READ_LINES).optional().describe("Maximum text lines or spreadsheet rows. PDF page selection uses pages."),
  pages: z.string().trim().min(1).max(200).optional().describe("Use for PDF page selection, such as 1-5 or 1-3,7. Do not use offset or limit to select PDF pages."),
  continuation: z.string().trim().min(1).max(MAX_READ_CONTINUATION_CHARS).optional()
    .describe("Opaque continuation returned by read when a result is incomplete. Pass it back with the same path. Omit it for a new read."),
  sheet: z.string().trim().min(1).max(255).optional().describe("Spreadsheet tab name."),
  modality: z.enum(READ_MODALITIES).optional().describe("auto chooses a low-cost format, text returns extracted text, image returns visual previews, both returns both. Image output requires a vision model."),
  include_images: z.boolean().optional().describe("Legacy auto-mode switch for document images. Prefer modality."),
});
const READ_ARGUMENT_NAMES = new Set([
  "path", "folder", "offset", "limit", "pages", "continuation", "sheet", "modality", "include_images",
  // Kept as a compatibility-only key so old PDF callers can get a corrective receipt.
  "page_text_offset",
]);
// Keep model-facing JSON Schema closed and concise. The runtime validator accepts
// unknown keys so legacy/stale callers can receive a helpful correction instead
// of a validation error before the tool has a chance to explain the right shape.
const readInputSchema = readInputObjectSchema.passthrough();
const readInputJsonSchema = z.toJSONSchema(readInputObjectSchema) as Record<string, unknown>;

function editDistance(left: string, right: string): number {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = row[0]!;
    row[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const above = row[rightIndex]!;
      row[rightIndex] = Math.min(
        above + 1,
        row[rightIndex - 1]! + 1,
        diagonal + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return row[right.length]!;
}

function closestReadArgument(unknownName: string): string | undefined {
  const candidate = [...READ_ARGUMENT_NAMES]
    .filter((name) => name !== "page_text_offset")
    .map((name) => ({ name, distance: editDistance(unknownName.toLowerCase(), name) }))
    .sort((left, right) => left.distance - right.distance || left.name.localeCompare(right.name))[0];
  return candidate && candidate.distance <= 2 ? candidate.name : undefined;
}

function readArgumentExample(path: string): string {
  const extension = extname(path).toLowerCase();
  const pathValue = JSON.stringify(path);
  if (extension === ".pdf") {
    return `For PDF page selection, use { path: ${pathValue}, pages: "1-3", modality: "text" }; omit offset and limit.`;
  }
  if ([".xlsx", ".xls", ".xlsm", ".xlsb", ".ods", ".csv", ".tsv"].includes(extension)) {
    return `For spreadsheet rows, use { path: ${pathValue}, offset: 1, limit: 100, modality: "text" }; add sheet: "Sheet1" when selecting a tab.`;
  }
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp", ".ico", ".tif", ".tiff"].includes(extension)) {
    return `For image inspection, use { path: ${pathValue}, modality: "image" } or modality: "both" for text plus image output.`;
  }
  if ([".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".mpeg", ".mpg"].includes(extension)) {
    return `For video previews, use { path: ${pathValue}, modality: "image" } or modality: "both"; use read_video for exact timestamps.`;
  }
  if ([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma"].includes(extension)) {
    return `For audio metadata, use { path: ${pathValue} }; read currently returns metadata rather than transcription.`;
  }
  if ([".doc", ".docx", ".odt", ".ppt", ".pptx", ".odp"].includes(extension)) {
    return `For document content, use { path: ${pathValue}, modality: "text" } or modality: "both" to request visual previews too.`;
  }
  return `For ordinary text and code, use { path: ${pathValue} }; for a line range use { path: ${pathValue}, offset: 1, limit: 400 }.`;
}

function rejectUnknownReadArguments(path: string, argumentNames: readonly string[]) {
  if (argumentNames.length === 0) return undefined;
  const corrections = argumentNames.slice(0, 6).map((name) => {
    const suggestion = closestReadArgument(name);
    return suggestion ? `${JSON.stringify(name)} (did you mean ${JSON.stringify(suggestion)}?)` : JSON.stringify(name);
  });
  const remaining = argumentNames.length - corrections.length;
  return {
    content: `Unknown read argument${argumentNames.length === 1 ? "" : "s"}: ${corrections.join(", ")}${remaining > 0 ? `, and ${remaining} more` : ""}. No file was read. ${readArgumentExample(path)}`,
    isError: true as const,
  };
}

function explainLegacyPageTextOffset(
  content: string,
  path: string,
  isPdf: boolean,
  modality: ReadModality,
  pages?: string,
  continuation?: string,
): string {
  const suggestion = isPdf
    ? continuation
      ? `For PDF text continuation use { path: ${JSON.stringify(path)}, continuation: "<copy the value returned by read>", modality: "text" }; omit page_text_offset.`
      : `For PDF text use { path: ${JSON.stringify(path)}, pages: ${JSON.stringify(pages ?? "1")}, modality: "text" }; omit page_text_offset and continue with the opaque continuation returned by read.`
    : `For ordinary text use { path: ${JSON.stringify(path)} }; for a line range use { path: ${JSON.stringify(path)}, offset: 1, limit: 400 }.`;
  const note = isPdf && modality === "image"
    ? `Ignored legacy page_text_offset because this PDF read requested images only. ${suggestion}`
    : `Ignored legacy page_text_offset. ${suggestion}`;
  return `${content}\n${note}`;
}

type ReadSlice = {
  readonly content: string;
  readonly totalLines: number;
  readonly shownLines: number;
  readonly nextOffset?: number;
  readonly lineTruncated: boolean;
  readonly contentHash: string;
};

interface PdfReadContinuation {
  readonly version: 1;
  readonly contentHash: string;
  readonly page: number;
  readonly offset: number;
}

function encodePdfReadContinuation(contentHash: string, page: number, offset: number): string {
  const payload: PdfReadContinuation = { version: 1, contentHash, page, offset };
  return `${PDF_READ_CONTINUATION_PREFIX}${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

function decodePdfReadContinuation(value: string): PdfReadContinuation {
  const encoded = value.startsWith(PDF_READ_CONTINUATION_PREFIX)
    ? value.slice(PDF_READ_CONTINUATION_PREFIX.length)
    : "";
  let payload: unknown;
  try {
    const bytes = Buffer.from(encoded, "base64url");
    if (!encoded || bytes.toString("base64url") !== encoded) throw new Error("invalid base64url");
    payload = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    throw new TypeError("The read continuation is invalid. Start a fresh read of the file.");
  }
  if (typeof payload !== "object" || payload === null) {
    throw new TypeError("The read continuation is invalid. Start a fresh read of the file.");
  }
  const item = payload as Record<string, unknown>;
  if (item.version !== 1 || typeof item.contentHash !== "string" || !/^[a-f0-9]{64}$/u.test(item.contentHash)
    || !Number.isSafeInteger(item.page) || (item.page as number) < 1
    || !Number.isSafeInteger(item.offset) || (item.offset as number) < 1) {
    throw new TypeError("The read continuation is invalid. Start a fresh read of the file.");
  }
  return item as unknown as PdfReadContinuation;
}

function addPdfReadContinuations(output: string, contentHash: string): string {
  return output.replace(/call read with pages="(\d+)", page_text_offset=(\d+), modality="text"/gu,
    (_match, pageValue: string, offsetValue: string) => {
      const continuation = encodePdfReadContinuation(contentHash, Number(pageValue), Number(offsetValue));
      return `call read again with the same path and continuation="${continuation}"`;
    });
}

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function resolveTrustedExtraReadPath(
  protectedRoot: string,
  requestedPath: string,
  additionalReadRoots: readonly string[],
): Promise<string | undefined> {
  if (!isAbsolute(requestedPath) || additionalReadRoots.length === 0) return undefined;
  const requested = resolve(requestedPath);
  const canonicalRoots = await Promise.all(additionalReadRoots.map(async (directory) => {
    const canonical = await realpath(directory).catch(() => undefined);
    if (!canonical) return undefined;
    const isStable = process.platform === "win32"
      ? canonical.toLowerCase() === resolve(directory).toLowerCase()
      : canonical === resolve(directory);
    return isStable ? canonical : undefined;
  }));
  const allowedExtra = canonicalRoots
    .filter((directory): directory is string => directory !== undefined)
    .find((directory) => within(directory, requested));
  if (!allowedExtra) return undefined;
  const actual = await realpath(requested);
  if (!within(allowedExtra, actual)) {
    throw new Error("Resolved path escapes its allowed read root.");
  }
  if (within(await realpath(protectedRoot), actual)) {
    throw new Error("Agent implementation files are protected.");
  }
  return actual;
}

async function readPath(
  root: string,
  protectedRoot: string,
  path: string,
  additionalReadRoots: readonly string[] = [],
  workspaceFolders?: readonly WorkspaceFolderEntry[],
  folder?: string,
  allowOutsideWorkspace = false,
): Promise<string> {
  const extraAllowed = await resolveTrustedExtraReadPath(
    protectedRoot,
    path,
    additionalReadRoots,
  );
  if (extraAllowed) return extraAllowed;

  if (workspaceFolders && workspaceFolders.length > 0) {
    const resolved = await resolveFolderPathTarget(workspaceFolders, protectedRoot, path, {
      ...(folder ? { folder } : {}),
      followSymlinks: true,
      ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
    });
    return resolved.path;
  }
  const workspaceRoot = await realpath(root);
  const requested = isAbsolute(path) ? resolve(path) : resolve(workspaceRoot, path);
  if (!within(workspaceRoot, requested)) {
    throw new Error(isAbsolute(path)
      ? "Absolute paths are limited to the task workspace, trusted skill roots, and tool output roots."
      : "Path must stay inside the task workspace.");
  }
  const actual = await realpath(requested);
  if (!within(workspaceRoot, actual)) {
    throw new Error("Resolved path escapes the task workspace.");
  }
  if (within(await realpath(protectedRoot), actual)) throw new Error("Agent implementation files are protected.");
  return actual;
}

async function readSlice(
  file: string,
  offset: number,
  limit: number,
  budgetTokens = MAX_READ_OUTPUT_TOKENS,
  signal?: AbortSignal,
): Promise<ReadSlice> {
  const decoder = new StringDecoder("utf8");
  const hash = createHash("sha256");
  const lines: SourceLine[] = [];
  let lineNumber = 0;
  let linePrefix = "";
  let lineLength = 0;
  let lineWasTruncated = false;
  let hasBinaryData = false;

  const commitLine = (): void => {
    lineNumber += 1;
    if (lineNumber >= offset && lineNumber < offset + limit) {
      const value = linePrefix.endsWith("\r")
        ? linePrefix.slice(0, -1)
        : linePrefix;
      const content = lineWasTruncated || value.length > MAX_READ_LINE_CHARS
        ? value.slice(0, Math.max(0, MAX_READ_LINE_CHARS - TRUNCATED_LINE_MARKER.length))
        : value;
      lines.push({
        number: lineNumber,
        text: content,
        ...((lineWasTruncated || value.length > MAX_READ_LINE_CHARS)
          ? { truncated: true }
          : {}),
      });
    }
    linePrefix = "";
    lineLength = 0;
    lineWasTruncated = false;
  };

  const acceptChunk = (chunk: string): void => {
    if (chunk.includes("\u0000")) hasBinaryData = true;
    let start = 0;
    let index = chunk.indexOf("\n");
    while (index !== -1) {
      appendLinePart(chunk.slice(start, index));
      commitLine();
      start = index + 1;
      index = chunk.indexOf("\n", start);
    }
    appendLinePart(chunk.slice(start));
  };

  const appendLinePart = (part: string): void => {
    lineLength += part.length;
    const remaining = MAX_READ_LINE_CHARS - linePrefix.length;
    if (remaining > 0) linePrefix += part.slice(0, remaining);
    if (part.length > remaining) lineWasTruncated = true;
  };

  for await (const chunk of createReadStream(file, signal ? { signal } : undefined)) {
    hash.update(chunk as Buffer);
    acceptChunk(decoder.write(chunk as Buffer));
  }
  acceptChunk(decoder.end());
  if (lineLength > 0 || linePrefix.length > 0) commitLine();
  if (hasBinaryData) throw new Error("Binary files cannot be read as UTF-8 text.");

  const slice = sliceLinesForModel(lines, {
    budgetTokens,
    startLine: offset,
    totalLines: lineNumber,
    maxLines: limit,
    maxCharacters: MAX_READ_OUTPUT_CHARS,
    cost: estimateTextTokens,
  });
  const nextOffset = slice.lastLine < lineNumber && slice.shownLines > 0
    ? slice.lastLine + 1
    : undefined;

  return {
    content: slice.text,
    totalLines: lineNumber,
    shownLines: slice.shownLines,
    ...(nextOffset === undefined ? {} : { nextOffset }),
    lineTruncated: slice.lineTruncated,
    contentHash: hash.digest("hex"),
  };
}

export interface WorkspaceReadOptions {
  readonly offset?: number;
  readonly limit?: number;
  readonly pages?: string;
  readonly continuation?: string;
  /** Internal PDF parser compatibility. The public read tool uses continuation instead. */
  readonly pageTextOffset?: number;
  readonly sheet?: string;
  readonly budgetTokens?: number;
  readonly vision?: boolean;
  /** Internal batch budget for visual attachments. */
  readonly maxImages?: number;
  readonly includeImages?: boolean;
  readonly modality?: ReadModality;
  readonly shrinkImage?: NonNullable<BrowserHostClient["shrinkImage"]>;
  readonly signal?: AbortSignal | undefined;
  readonly additionalReadRoots?: readonly string[];
  readonly workspaceFolders?: readonly WorkspaceFolderEntry[];
  readonly folder?: string;
  readonly allowOutsideWorkspace?: boolean;
}

async function readWorkspaceFileImpl(
  root: string,
  protectedRoot: string,
  path: string,
  options: WorkspaceReadOptions = {},
): Promise<{
  readonly content: string;
  readonly contentHash?: string;
  readonly images?: readonly ImageAttachment[];
}> {
  const offset = options.offset ?? 1;
  const limit = options.limit ?? DEFAULT_READ_LINES;
  const target = await readPath(
    root,
    protectedRoot,
    path,
    options.additionalReadRoots,
    options.workspaceFolders,
    options.folder,
    options.allowOutsideWorkspace === true,
  );
  const metadata = await stat(target);
  if (!metadata.isFile()) throw new Error("The requested workspace path is not a file.");
  const isPdf = extname(target).toLowerCase() === ".pdf";
  const continuationUsesText = isPdf && options.continuation !== undefined
    && (options.modality === undefined || options.modality === "auto");
  const modality = resolveReadModality(target, continuationUsesText ? "text" : options.modality,
    options.vision === true, options.includeImages);
  const wantsText = modality !== "image";
  const wantsImage = modality !== "text";
  const explicitVisual = options.modality === "image" || options.modality === "both" || Boolean(options.pages && wantsImage);

  if (AUDIO_EXTENSIONS.has(extname(target).toLowerCase())) {
    if (wantsImage) throw new Error('Audio visual previews are unavailable. Use modality="text" for audio metadata.');
    return { content: await readAudioMetadata(target, options.signal) };
  }

  if (VIDEO_EXTENSIONS.has(extname(target).toLowerCase())) {
    const video = await inspectVideo(target, wantsImage ? "samples" : "meta", {
      ...(wantsImage && options.maxImages !== undefined ? { maxFrames: Math.min(4, options.maxImages) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!video.ok) throw new Error(video.output);
    return { content: video.output, ...(video.images ? { images: video.images } : {}) };
  }

  const imageMime = IMAGE_MIME_BY_EXT[extname(target).toLowerCase()];
  if (imageMime) {
    if (!wantsImage) {
      const prefix = await readImagePrefix(target);
      if (!matchesImageSignature(prefix, imageMime)) throw new Error("Image content does not match its file extension or is malformed.");
      await recordRead(target);
      return { content: `Image ${extname(target).slice(1).toUpperCase()} (${metadata.size} bytes). Text mode returns metadata only; no OCR was performed.` };
    }
    const originalBytes = metadata.size <= MAX_IMAGE_BYTES
      ? await readFile(target)
      : undefined;
    const imagePrefix = originalBytes ?? await readImagePrefix(target);
    if (!matchesImageSignature(imagePrefix, imageMime)) {
      if (metadata.size > MAX_IMAGE_BYTES) {
        return {
          content: `Image ${metadata.size} bytes exceeds the ${MAX_IMAGE_BYTES}-byte attachment limit. `
            + "It could not be validated or downscaled, so it was not attached. Resize or crop it and try again.",
        };
      }
      throw new Error("Image content does not match its file extension or is malformed.");
    }
    const dimensions = originalBytes ? imageDimensions(originalBytes, imageMime) : undefined;
    const needsResize = NORMALIZE_IMAGE_EXTENSIONS.has(extname(target).toLowerCase())
      || !originalBytes || !dimensions || Math.max(dimensions.width, dimensions.height) > MAX_IMAGE_EDGE;
    let shrunk = needsResize && options.shrinkImage
      ? await options.shrinkImage({
          path: target,
          maxBytes: MAX_IMAGE_BYTES,
          maxEdge: MAX_IMAGE_EDGE,
        }, options.signal).catch(() => undefined)
      : undefined;
    if (needsResize && !usableResizedImage(shrunk)) {
      const { resizeImagePreview } = await import("./imagePreview.js");
      shrunk = await resizeImagePreview(target, originalBytes, metadata.size, imageMime, MAX_IMAGE_EDGE, MAX_IMAGE_BYTES, options.signal)
        .catch(() => undefined);
      options.signal?.throwIfAborted();
    }
    const resized = usableResizedImage(shrunk);
    if ((!originalBytes || (dimensions && Math.max(dimensions.width, dimensions.height) > MAX_IMAGE_EDGE)) && !resized) {
      return {
        content: `Image (${metadata.size} bytes) exceeds the attachment size or dimension limit. `
          + "Automatic downscaling is unavailable or failed, so the image was not attached. Resize or crop it and try again.",
      };
    }
    const attachResized = Boolean(resized && needsResize);
    const bytes = attachResized ? resized!.bytes : originalBytes!;
    const attachedMime = attachResized ? resized!.mimeType : imageMime;
    const width = shrunk?.width;
    const height = shrunk?.height;
    const originalWidth = shrunk?.originalWidth;
    const originalHeight = shrunk?.originalHeight;
    const downsized = typeof width === "number"
      && typeof height === "number"
      && typeof originalWidth === "number"
      && typeof originalHeight === "number"
      && (width < originalWidth || height < originalHeight)
      ? {
          width,
          height,
          originalWidth,
          originalHeight,
        }
      : undefined;
    const sourceHash = originalBytes
      ? createHash("sha256").update(originalBytes).digest("hex")
      : await hashFile(target);
    const resizeNotice = attachResized
      ? (NORMALIZE_IMAGE_EXTENSIONS.has(extname(target).toLowerCase())
        ? ` Image was converted from ${extname(target).slice(1).toUpperCase()} to ${attachedMime.slice("image/".length).toUpperCase()} for model compatibility.`
        : "")
        + (downsized
          ? ` Image was automatically downscaled from ${downsized.originalWidth}x${downsized.originalHeight}`
            + ` to ${downsized.width}x${downsized.height}; this is a reduced copy.`
          : "")
      : "";
    await recordRead(target, sourceHash);
    return {
      content: `Image ${extname(target).slice(1).toUpperCase()} (${metadata.size} bytes) attached.${resizeNotice} Inspect it directly.`,
      images: [{ mimeType: attachedMime, data: attachResized ? resized!.data : bytes.toString("base64") }],
    };
  }

  if (isPdf) {
    if (metadata.size > MAX_PDF_BYTES) throw new RangeError(`PDF exceeds the ${MAX_PDF_BYTES} byte extraction limit.`);
    const bytes = await readFile(target, options.signal ? { signal: options.signal } : undefined);
    if (bytes.byteLength > MAX_PDF_BYTES) throw new RangeError(`PDF exceeds the ${MAX_PDF_BYTES} byte extraction limit.`);
    const sourceHash = createHash("sha256").update(bytes).digest("hex");
    const continuation = options.continuation && wantsText
      ? decodePdfReadContinuation(options.continuation)
      : undefined;
    if (continuation && continuation.contentHash !== sourceHash) {
      throw new TypeError("This PDF changed after the continuation was created. Read the page again without continuation.");
    }
    if (continuation && options.pages && options.pages.trim() !== String(continuation.page)) {
      throw new TypeError(`This continuation resumes PDF page ${continuation.page}. Omit pages or set pages="${continuation.page}".`);
    }
    // Agents sometimes send text pagination alongside pages. Keep the selected
    // pages intact, and accept offset/limit as page aliases when pages is absent.
    const pdfPages = continuation ? String(continuation.page) : options.pages ?? (options.offset !== undefined || options.limit !== undefined
      ? `${offset}-${offset + Math.min(limit, MAX_PDF_PAGES_PER_REQUEST) - 1}` : undefined);
    const pdf = wantsText ? await readPdfTextBytes(bytes, {
      ...(pdfPages === undefined ? {} : { pages: pdfPages }),
      ...((continuation?.offset ?? options.pageTextOffset) === undefined
        ? {} : { pageTextOffset: continuation?.offset ?? options.pageTextOffset }),
      ...(options.signal ? { signal: options.signal } : {}),
      maxChars: Math.min(MAX_READ_OUTPUT_CHARS, (options.budgetTokens ?? MAX_READ_OUTPUT_TOKENS) * 3),
    }) : undefined;
    await recordRead(target, sourceHash);
    let visual: { images: readonly ImageAttachment[]; note: string } | undefined;
    if (wantsImage) {
      try {
        const { renderPdfBytes } = await import("../../context/Pdf/pdfVisual.js");
        const rendered = await renderPdfBytes(bytes, pdfPages, options.signal, options.maxImages);
        visual = { images: rendered.images, note: `\nVisual pages attached: ${rendered.images.map((image) => image.label).join(", ")}.`
          + (rendered.omitted.length ? ` Remaining visual pages: ${rendered.omitted.join(", ")}. Request them with pages.` : "") };
      } catch (error) {
        options.signal?.throwIfAborted();
        if (!wantsText) throw new Error(`PDF page rendering failed: ${error instanceof Error ? error.message : String(error)}`);
        visual = { images: [], note: `\nPDF page rendering failed: ${error instanceof Error ? error.message : String(error)}. Text is available above.` };
      }
    }
    const appendVisual = (content: string) => ({
      content: content + (visual?.note ?? "") + (options.pages && (options.offset !== undefined || options.limit !== undefined)
        ? `\nPDF page selection uses pages, so offset/limit were ignored. Example text read: { path: ${JSON.stringify(path)}, pages: ${JSON.stringify(options.pages)}, modality: "text" }. Omit offset and limit.` : ""),
      ...(visual?.images.length ? { images: visual.images } : {}),
    });
    if (!pdf) return appendVisual("PDF visual preview.");
    return appendVisual(addPdfReadContinuations(pdf.output, sourceHash));
  }
  if (isOfficeDocument(target)) {
    if (metadata.size > MAX_DOCUMENT_BYTES) throw new RangeError("Office document exceeds the 32 MiB extraction limit.");
    const bytes = await readFile(target, options.signal ? { signal: options.signal } : undefined);
    if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new RangeError("Office document exceeds the 32 MiB extraction limit.");
    const sourceHash = createHash("sha256").update(bytes).digest("hex");
    const extension = extname(target).toLowerCase();
    const isDelimited = extension === ".csv" || extension === ".tsv";
    const isOpenDocument = extension === ".odt" || extension === ".odp";
    const documentCache = createOfficeDocumentCache();
    if (isOpenDocument && options.pages) {
      throw new TypeError("Page selection is unavailable for ODT/ODP. Read structured text with offset/limit and omit pages; visual mode can include embedded images.");
    }
    const selectedSheet = [".xlsx", ".xls", ".xlsm", ".xlsb", ".ods"].includes(extension)
      && (Boolean(options.sheet) || !options.pages);
    let layoutFailure: string | undefined;
    if (wantsImage && explicitVisual && !isDelimited && !selectedSheet && !isOpenDocument) {
      try {
        const { renderOfficePagesBytes } = await import("../../context/Documents/officePages.js");
        const rendered = await renderOfficePagesBytes(bytes, options.pages, options.signal, options.maxImages, documentCache);
        const content = wantsText ? await readOfficeDocumentBytes(bytes, extension, {
          offset, limit, budgetTokens: options.budgetTokens ?? MAX_READ_OUTPUT_TOKENS, maxChars: MAX_READ_OUTPUT_CHARS,
          ...(options.sheet && [".xlsx", ".xls", ".xlsm", ".xlsb", ".ods"].includes(extension) ? { sheet: options.sheet } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        }, documentCache) : "Office visual preview.";
        await recordRead(target, sourceHash);
        return { content: content + `\nLocally rendered Office preview (layout may differ). Visual pages attached: ${rendered.images.map((image) => image.label).join(", ")}.`
          + (rendered.omitted.length ? ` Remaining pages: ${rendered.omitted.join(", ")}. Request them with pages.` : ""), images: rendered.images };
      } catch (error) {
        options.signal?.throwIfAborted();
        layoutFailure = error instanceof Error ? error.message : String(error);
        if (options.pages) throw new Error(`Requested Office pages could not be rendered: ${layoutFailure}`);
      }
    }
    const content = await readOfficeDocumentBytes(bytes, extension, {
      offset, limit, budgetTokens: options.budgetTokens ?? MAX_READ_OUTPUT_TOKENS,
      maxChars: MAX_READ_OUTPUT_CHARS,
      ...(options.sheet && [".xlsx", ".xls", ".xlsm", ".xlsb", ".ods", ".csv", ".tsv"].includes(extname(target).toLowerCase())
        ? { sheet: options.sheet } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    }, documentCache);
    await recordRead(target, sourceHash);
    if (wantsImage && selectedSheet) {
      const { renderTextPreview } = await import("./textVisual.js");
      const { spreadsheetImageNames } = await import("../../context/Documents/spreadsheetVisual.js");
      const { readOfficeImagesBytes } = await import("../../context/Documents/officeVisual.js");
      const names = spreadsheetImageNames(bytes, options.sheet, documentCache);
      const maxImages = Math.max(1, options.maxImages ?? 8);
      const embedded = names?.size
        ? await readOfficeImagesBytes(bytes, options.signal, maxImages, names, documentCache)
        : { images: [], skipped: 0 };
      const images = embedded.images.length >= maxImages
        ? embedded.images
        : [renderTextPreview(target, content), ...embedded.images];
      return { content: (wantsText ? content : "Selected sheet preview.")
        + "\nVisuals include extracted sheet rows and any available embedded images."
        + (embedded.skipped ? ` ${embedded.skipped} embedded image(s) exceeded the limit or could not be decoded.` : ""), images };
    }
    if (wantsImage && [".docx", ".pptx", ".odt", ".odp", ".xlsx", ".xlsm", ".xlsb", ".ods"].includes(extension)) {
      try {
        const { readOfficeImagesBytes } = await import("../../context/Documents/officeVisual.js");
        const { images, skipped } = await readOfficeImagesBytes(bytes, options.signal, options.maxImages, undefined, documentCache);
        const previews = images.length ? images : [(await import("./textVisual.js")).renderTextPreview(target, content)];
        return {
          content: (wantsText ? content : "Office preview.") + (layoutFailure ? `\nPage rendering unavailable: ${layoutFailure}. Showing extracted content instead.` : "") + (images.length ? `\nEmbedded images attached: ${images.map((image) => image.label).join(", ")}.` : "\nGenerated text preview attached.")
            + (skipped ? `\n${skipped} embedded media item(s) were unsupported or exceeded the image limit.` : ""),
          images: previews,
        };
      } catch (error) {
        options.signal?.throwIfAborted();
        return { content: (wantsText ? content : "Office preview unavailable.") + `\nEmbedded image extraction failed: ${error instanceof Error ? error.message : String(error)}.` };
      }
    }
    if (wantsImage) {
      const { renderTextPreview } = await import("./textVisual.js");
      return { content: wantsText ? content : "Generated text preview attached.", images: [renderTextPreview(target, content)] };
    }
    return { content };
  }
  const slice = await readSlice(target, offset, limit, options.budgetTokens, options.signal);
  await recordRead(target, slice.contentHash);
  if (wantsImage) {
    const { renderTextPreview } = await import("./textVisual.js");
    return { content: wantsText ? slice.content : "Generated text preview attached.", images: [renderTextPreview(target, slice.content)], contentHash: slice.contentHash };
  }
  return {
    content: slice.content,
    contentHash: slice.contentHash,
  };
}

export async function readWorkspaceFile(
  root: string,
  protectedRoot: string,
  path: string,
  options: WorkspaceReadOptions = {},
): Promise<{
  readonly content: string;
  readonly contentHash?: string;
  readonly images?: readonly ImageAttachment[];
}> {
  const result = await readWorkspaceFileImpl(root, protectedRoot, path, options);
  const isPdf = extname(path).toLowerCase() === ".pdf";
  const modality = resolveReadModality(path, options.modality, options.vision === true, options.includeImages);
  const ignoredPageTextOffset = options.pageTextOffset !== undefined && (!isPdf || modality === "image");
  const ignoredContinuation = options.continuation !== undefined && (!isPdf || modality === "image");
  if (!ignoredPageTextOffset && !ignoredContinuation) return result;
  const guidance = [
    ...(ignoredPageTextOffset ? [isPdf
      ? 'Ignored the internal PDF text offset because this read is image-only. Use modality="text" or "both" to continue PDF text.'
      : "Ignored the internal PDF text offset because this is not a PDF. For a Markdown, code, or skill line range, use offset=1 and limit=400."] : []),
    ...(ignoredContinuation ? [isPdf
      ? 'Ignored continuation because PDF continuation resumes text only. Use modality="text" or "both" with the same path.'
      : "Ignored continuation because it belongs to a previous partial read of another file. For a text line range, use offset and limit."] : []),
  ].join("\n");
  return { ...result, content: `${result.content}\n${guidance}` };
}

export const read = definePlugin({
  name: "@vibeharness/agent.read",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
  optionalInject: [BrowserHostToken, ModelProviderToken, ExtensionSkillRootsToken, WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const provider = context.has(ModelProviderToken)
    ? context.get(ModelProviderToken)
    : undefined;
  const browserHost = context.has(BrowserHostToken)
    ? context.get(BrowserHostToken)
    : createBrowserHostFromEnv();
  const extensionSkillRoots = context.has(ExtensionSkillRootsToken)
    ? context.get(ExtensionSkillRootsToken)
    : undefined;
  const visionCache = new ModelVisionCache();
  const lineLimitProgram = createNumericToolProgram({
    toolId: "read",
    operation: "set_line_limit",
    setting: "maxLines",
    initialValue: 400,
    minimum: 1,
    maximum: MAX_READ_LINES,
    constraints: [
      "The default text slice must be between 1 and 800 lines.",
      "Workspace containment, protected paths, image size, and PDF page caps cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "read",
      description: "Read a bounded workspace file or an indexed skill file, or attach an image for visual inspection. "
        + "For ordinary Markdown, code, and skill files, pass path; use offset/limit only to read a line range (for example offset=1, limit=400). "
        + "For PDF page selection, pass pages like 1-5 or 1-3,7 and omit offset/limit. "
        + "Do not combine pages with offset or limit. Older offset/limit-only PDF calls remain accepted for compatibility, but new PDF calls must use pages. "
        + "For any incomplete result, pass its opaque continuation back with the same path. PDF text continuation resumes the selected page automatically, and defaults to text to avoid rendering the same page again. "
        + "Choose modality=auto (default), text, image, or both. Image output requires vision. "
        + "Explicit image/both renders document pages locally, source text previews, or sampled video frames. "
        + "Auto uses inexpensive embedded images for Office files. PDF renders at most 8 pages per request. "
        + "Read DOCX, DOC, PPTX, PPT, ODT, ODP, XLSX, XLS, XLSM, XLSB, ODS, CSV, TSV and video directly. "
        + "ODT and ODP text and embedded raster images are supported; local page-layout rendering is not available for those formats. "
        + "Video previews require ffmpeg and a vision-capable model; use read_video for exact timestamps. "
        + "Audio reads return metadata using ffprobe; transcription requires a separate tool. "
        + "For spreadsheets use sheet to select a tab and offset/limit for rows. "
        + "Image reading requires a vision-capable selected model. Agent implementation files are excluded.",
      inputSchema: readInputSchema,
      inputJsonSchema: readInputJsonSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async (input, execution) => {
      const { path, folder, offset, limit, pages, continuation, sheet, modality, include_images } = input;
      const unknownArguments = Object.keys(input).filter((key) => !READ_ARGUMENT_NAMES.has(key));
      const unknownArgumentError = rejectUnknownReadArguments(path, unknownArguments);
      if (unknownArgumentError) return unknownArgumentError;
      const hasLegacyPageTextOffset = Object.prototype.hasOwnProperty.call(input, "page_text_offset");
      const workspaceFolders = resolvePluginWorkspaceFolders(context, root);
      const [skillRoots, outputRoots] = await Promise.all([
        userSkillReadRoots(
          context.config.homeDirectory,
          context.config.builtinSkillsDirectory,
          extensionSkillRoots?.(),
        ),
        toolOutputReadRoots(),
      ]);
      const additionalReadRoots = [...skillRoots, ...outputRoots];
      const effectiveLimit = Math.min(limit ?? lineLimitProgram.value(), lineLimitProgram.value());
      const extension = extname(path).toLowerCase();
      const couldBeImage = mayReadVisuals(path, modality, include_images);
      const vision = couldBeImage && provider
        ? await visionCache.supports(provider, execution.model)
        : false;
      const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
      const result = await readWorkspaceFile(root, protectedRoot, path, {
        ...(offset === undefined ? {} : { offset }),
        ...(extension === ".pdf" || VIDEO_EXTENSIONS.has(extension) || AUDIO_EXTENSIONS.has(extension)
          ? (limit === undefined ? {} : { limit }) : { limit: effectiveLimit }),
        ...(pages === undefined ? {} : { pages }),
        ...(continuation === undefined ? {} : { continuation }),
        ...(sheet === undefined ? {} : { sheet }),
        vision,
        ...(modality === undefined ? {} : { modality }),
        ...(include_images === undefined ? {} : { includeImages: include_images }),
        ...(browserHost?.shrinkImage === undefined
          ? {}
          : { shrinkImage: browserHost.shrinkImage.bind(browserHost) }),
        signal: execution.signal,
        additionalReadRoots,
        workspaceFolders,
        ...(folder ? { folder } : {}),
        ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
      });
      return {
        content: hasLegacyPageTextOffset
          ? explainLegacyPageTextOffset(result.content, path, extension === ".pdf", modality ?? "auto", pages, continuation)
          : result.content,
        ...(result.images === undefined ? {} : { images: result.images }),
      };
    },
    program: lineLimitProgram.program,
    commitCandidate: lineLimitProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});

function matchesImageSignature(
  bytes: Buffer,
  mimeType: ImageAttachment["mimeType"],
): boolean {
  switch (mimeType) {
    case "image/png":
      return bytes.length >= 8
        && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "image/jpeg":
      return bytes.length >= 3
        && bytes[0] === 0xff
        && bytes[1] === 0xd8
        && bytes[2] === 0xff;
    case "image/gif":
      return bytes.subarray(0, 6).toString("ascii") === "GIF87a"
        || bytes.subarray(0, 6).toString("ascii") === "GIF89a";
    case "image/webp":
      return bytes.length >= 12
        && bytes.subarray(0, 4).toString("ascii") === "RIFF"
        && bytes.subarray(8, 12).toString("ascii") === "WEBP";
    case "image/bmp":
      return bytes.length >= 26 && bytes.subarray(0, 2).toString("ascii") === "BM";
    case "image/x-icon":
      return bytes.length >= 22 && bytes[0] === 0 && bytes[1] === 0
        && bytes[2] === 1 && bytes[3] === 0;
    case "image/tiff":
      return bytes.length >= 8 && (
        (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0)
        || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 0x2a)
      );
    case "image/avif": {
      if (bytes.length < 16 || bytes.subarray(4, 8).toString("ascii") !== "ftyp") return false;
      const boxLength = Math.min(bytes.readUInt32BE(0), bytes.length);
      for (let offset = 8; offset + 4 <= boxLength; offset += 4) {
        const brand = bytes.subarray(offset, offset + 4).toString("ascii");
        if (brand === "avif" || brand === "avis") return true;
      }
      return false;
    }
  }
  return false;
}

async function readImagePrefix(file: string): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    // AVIF ftyp boxes may list the AVIF brand among compatible brands after
    // the major brand and minor version, so keep a small bounded header window.
    const prefix = Buffer.alloc(64);
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
    return prefix.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function usableResizedImage(
  result: Awaited<ReturnType<NonNullable<BrowserHostClient["shrinkImage"]>>> | undefined,
): { readonly bytes: Buffer; readonly data: string; readonly mimeType: ImageAttachment["mimeType"] } | undefined {
  if (!result?.ok || !result.data || result.data.length > MAX_IMAGE_BYTES * 2) return undefined;
  if (result.mimeType !== "image/png" && result.mimeType !== "image/jpeg") return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(result.data)) return undefined;

  const bytes = Buffer.from(result.data, "base64");
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return undefined;
  if (!matchesImageSignature(bytes, result.mimeType)) return undefined;
  return { bytes, data: result.data, mimeType: result.mimeType };
}
