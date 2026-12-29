import {
  definePlugin,
  ModelProviderToken,
  ToolCatalogToken,
  createNumericToolProgram,
  defineTool,
  type ImageAttachment,
  type ModelProvider,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import { recordRead } from "../../context/ReadState/readState.js";
import { readPdfText } from "../../context/Pdf/pdf.js";
import { isOfficeDocument, readOfficeDocument } from "../../context/Documents/officeDocument.js";
import { inspectVideo } from "../VideoTool/video.js";
import { readAudioMetadata } from "./audioMetadata.js";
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
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1_568;
const IMAGE_MIME_BY_EXT: Readonly<Record<string, ImageAttachment["mimeType"]>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".mpeg", ".mpg"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma"]);

export function isMediaFile(path: string): boolean {
  const extension = extname(path).toLowerCase();
  return VIDEO_EXTENSIONS.has(extension) || AUDIO_EXTENSIONS.has(extension);
}

const readInputSchema = z.object({
  path: z.string().min(1),
  folder: z.string().trim().min(1).optional(),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(MAX_READ_LINES).optional(),
  pages: z.string().trim().min(1).max(200).optional(),
  sheet: z.string().trim().min(1).max(255).optional(),
});

type ReadSlice = {
  readonly content: string;
  readonly totalLines: number;
  readonly shownLines: number;
  readonly nextOffset?: number;
  readonly lineTruncated: boolean;
  readonly contentHash: string;
};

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
  readonly sheet?: string;
  readonly budgetTokens?: number;
  readonly vision?: boolean;
  readonly shrinkImage?: NonNullable<BrowserHostClient["shrinkImage"]>;
  readonly signal?: AbortSignal | undefined;
  readonly additionalReadRoots?: readonly string[];
  readonly workspaceFolders?: readonly WorkspaceFolderEntry[];
  readonly folder?: string;
  readonly allowOutsideWorkspace?: boolean;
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

  if (AUDIO_EXTENSIONS.has(extname(target).toLowerCase())) {
    if (options.pages || options.sheet || options.offset || options.limit) {
      throw new Error("Audio metadata reads do not use pages, sheet, offset, or limit.");
    }
    return { content: await readAudioMetadata(target, options.signal) };
  }

  if (VIDEO_EXTENSIONS.has(extname(target).toLowerCase())) {
    if (options.pages || options.sheet || options.offset || options.limit) {
      throw new Error("Video reads do not use pages, sheet, offset, or limit. Use read_video for exact timestamps.");
    }
    const video = await inspectVideo(target, options.vision ? "storyboard" : "meta", {
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!video.ok) throw new Error(video.output);
    return { content: video.output, ...(video.images ? { images: video.images } : {}) };
  }

  const imageMime = IMAGE_MIME_BY_EXT[extname(target).toLowerCase()];
  if (imageMime) {
    if (!options.vision) {
      throw new Error("The selected model does not support image input.");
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
    const shrunk = options.shrinkImage
      ? await options.shrinkImage({
          path: target,
          maxBytes: MAX_IMAGE_BYTES,
          maxEdge: MAX_IMAGE_EDGE,
        }, options.signal).catch(() => undefined)
      : undefined;
    const resized = usableResizedImage(shrunk);
    const needsByteResize = metadata.size > MAX_IMAGE_BYTES;
    const needsEdgeResize = (shrunk?.originalWidth ?? 0) > MAX_IMAGE_EDGE
      || (shrunk?.originalHeight ?? 0) > MAX_IMAGE_EDGE;
    if (!originalBytes && !resized) {
      return {
        content: `Image ${metadata.size} bytes exceeds the ${MAX_IMAGE_BYTES}-byte attachment limit. `
          + "Automatic downscaling is unavailable or failed, so the image was not attached.",
      };
    }
    const attachResized = Boolean(resized && (needsByteResize || needsEdgeResize));
    const bytes = attachResized ? resized!.bytes : originalBytes!;
    const attachedMime = attachResized ? resized!.mimeType : imageMime;
    const sourceHash = originalBytes
      ? createHash("sha256").update(originalBytes).digest("hex")
      : await hashFile(target);
    const resizeNotice = attachResized
      ? ` Image was automatically downscaled from ${shrunk?.originalWidth ?? "?"}x${shrunk?.originalHeight ?? "?"}`
        + ` to ${shrunk?.width ?? "?"}x${shrunk?.height ?? "?"}; this is a reduced copy.`
      : "";
    await recordRead(target, sourceHash);
    return {
      content: `Image ${extname(target).slice(1).toUpperCase()} (${metadata.size} bytes) attached.${resizeNotice} Inspect it directly.`,
      images: [{ mimeType: attachedMime, data: attachResized ? resized!.data : bytes.toString("base64") }],
    };
  }

  if (extname(target).toLowerCase() === ".pdf") {
    if (offset !== 1 || limit !== DEFAULT_READ_LINES) {
      throw new Error("PDF reads use the pages parameter instead of offset or limit.");
    }
    const pdf = await readPdfText(target, {
      ...(options.pages === undefined ? {} : { pages: options.pages }),
      maxChars: MAX_READ_OUTPUT_CHARS,
    });
    await recordRead(target);
    return { content: pdf.output };
  }
  if (isOfficeDocument(target)) {
    if (options.pages) throw new Error("Office documents use offset and limit, or sheet for spreadsheets.");
    const content = await readOfficeDocument(target, {
      offset, limit, budgetTokens: options.budgetTokens ?? MAX_READ_OUTPUT_TOKENS,
      maxChars: MAX_READ_OUTPUT_CHARS,
      ...(options.sheet ? { sheet: options.sheet } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    await recordRead(target);
    return { content };
  }
  if (options.sheet) throw new Error("The sheet parameter is only available for spreadsheets.");
  const slice = await readSlice(target, offset, limit, options.budgetTokens, options.signal);
  await recordRead(target, slice.contentHash);
  return {
    content: slice.content,
    contentHash: slice.contentHash,
  };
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
  const visionCache = new Map<string, boolean>();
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
        + "Use offset to continue text files; use pages like 1-5 or 1-3,7 for PDFs. "
        + "Read DOCX, DOC, PPTX, PPT, XLSX, XLS, XLSM, XLSB, ODS, CSV, TSV and video directly. "
        + "Video previews require ffmpeg and a vision-capable model; use read_video for exact timestamps. "
        + "Audio reads return metadata using ffprobe; transcription requires a separate tool. "
        + "For spreadsheets use sheet to select a tab and offset/limit for rows. "
        + "Image reading requires a vision-capable selected model. Agent implementation files are excluded.",
      inputSchema: readInputSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async ({ path, folder, offset, limit, pages, sheet }, execution) => {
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
      const effectiveLimit = extname(path).toLowerCase() === ".pdf"
        ? limit ?? DEFAULT_READ_LINES
        : Math.min(limit ?? lineLimitProgram.value(), lineLimitProgram.value());
      const extension = extname(path).toLowerCase();
      const couldBeImage = IMAGE_MIME_BY_EXT[extension] !== undefined || VIDEO_EXTENSIONS.has(extension);
      const vision = couldBeImage && provider
        ? await selectedModelSupportsVision(provider, execution.model, visionCache)
        : false;
      const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
      const result = await readWorkspaceFile(root, protectedRoot, path, {
        ...(offset === undefined ? {} : { offset }),
        ...(VIDEO_EXTENSIONS.has(extension) || AUDIO_EXTENSIONS.has(extension)
          ? (limit === undefined ? {} : { limit }) : { limit: effectiveLimit }),
        ...(pages === undefined ? {} : { pages }),
        ...(sheet === undefined ? {} : { sheet }),
        vision,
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
        content: result.content,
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

async function selectedModelSupportsVision(
  provider: ModelProvider | undefined,
  selectedModel: string | undefined,
  cache: Map<string, boolean>,
): Promise<boolean> {
  if (!provider) return false;
  const defaultProvider = process.env.VIBEHARNESS_DEFAULT_PROVIDER === "openai"
    ? "openai"
    : "deepseek";
  const key = selectedModel ?? `default:${defaultProvider}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  try {
    const supportsVision = selectedModel
      ? (await provider.resolveModel(selectedModel)).vision === true
      : (await provider.listModels())
        .find((candidate) => candidate.provider === defaultProvider)?.vision === true;
    cache.set(key, supportsVision);
    return supportsVision;
  } catch {
    return false;
  }
}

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
  }
  return false;
}

async function readImagePrefix(file: string): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const prefix = Buffer.alloc(12);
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
