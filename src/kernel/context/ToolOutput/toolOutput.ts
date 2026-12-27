import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  isReadOnlyOrPermissionError,
  resolveGlobalAppTempRoot,
  resolveOwnedDirectorySegments,
} from "../../platform/storagePaths.js";
import { estimateTextTokens } from "../Window/tokenBudget.js";

export const TOOL_OUTPUT_DIRECTORY = ".vibeharness/tool-output";
export const TOOL_OUTPUT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_INLINE_TOOL_OUTPUT_CHARS = 16_000;
export const MAX_INLINE_TOOL_OUTPUT_TOKENS = 4_000;

export type BoundedToolOutput = {
  readonly content: string;
  readonly truncated: boolean;
  readonly artifactPath?: string;
};

export interface TokenTruncation {
  readonly text: string;
  readonly truncated: boolean;
  readonly originalTokens: number;
  readonly omittedTokens: number;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function ensureOwnedDirectory(root: string, relativePath: string): Promise<string> {
  const target = resolve(root, relativePath);
  try {
    const actual = await realpath(target);
    if (!within(root, actual)) throw new Error("Tool output directory escapes the workspace.");
    return actual;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }

  await mkdir(target);
  const actual = await realpath(target);
  if (!within(root, actual)) throw new Error("Tool output directory escapes the workspace.");
  return actual;
}

function safeToolName(tool: string): string {
  const name = basename(tool).toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 40);
  return name || "tool";
}

function safeBoundary(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return index;
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
}

function excerpt(text: string, maxCharacters: number): string {
  if (text.length <= maxCharacters) return text;
  const head = safeBoundary(text, Math.floor(maxCharacters * 0.55));
  const tailLength = Math.floor(maxCharacters * 0.35);
  const tailStart = safeBoundary(text, text.length - tailLength);
  const omitted = text.length - head - (text.length - tailStart);
  return `${text.slice(0, head)}\n... [${omitted} characters omitted] ...\n${text.slice(tailStart)}`;
}

export function truncateToTokens(
  text: string,
  maxTokens: number,
  maxCharacters = Number.POSITIVE_INFINITY,
): TokenTruncation {
  const originalTokens = estimateTextTokens(text);
  if (originalTokens <= maxTokens && text.length <= maxCharacters) {
    return { text, truncated: false, originalTokens, omittedTokens: 0 };
  }

  const contentBudget = Math.max(0, maxTokens - Math.max(8, Math.ceil(maxTokens * 0.08)));
  let low = 0;
  let high = Math.min(text.length, maxCharacters);
  let best = "";
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = excerpt(text, middle);
    if (estimateTextTokens(candidate) <= contentBudget) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  const visibleTokens = estimateTextTokens(best);
  const omittedTokens = Math.max(1, Math.round(originalTokens - visibleTokens));
  const note = `... [truncated ${omittedTokens} of ${originalTokens} estimated tokens]`;
  return {
    text: `${best}\n${note}`,
    truncated: true,
    originalTokens,
    omittedTokens,
  };
}

export function globalToolOutputDirectory(): string {
  return join(resolveGlobalAppTempRoot(), "tool-output");
}

export async function toolOutputReadRoots(): Promise<string[]> {
  const baseRoot = resolveGlobalAppTempRoot();
  const directory = await resolveOwnedDirectorySegments(
    baseRoot,
    ["tool-output"],
    false,
    "Tool output",
  ).catch(() => null);
  return directory ? [directory] : [];
}

async function writeToolOutputArtifact(
  outputDirectory: string,
  tool: string,
  text: string,
): Promise<string> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `${safeToolName(tool)}-${timestamp}-${randomUUID().slice(0, 8)}.log`;
  const target = resolve(outputDirectory, filename);
  await writeFile(target, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
  await cleanupToolOutput(outputDirectory);
  return target;
}

export async function persistToolOutput(
  workspace: string,
  tool: string,
  text: string,
): Promise<string> {
  try {
    const root = await realpath(resolve(workspace));
    const appDirectory = await ensureOwnedDirectory(root, ".vibeharness");
    const outputDirectory = await ensureOwnedDirectory(appDirectory, "tool-output");
    const target = await writeToolOutputArtifact(outputDirectory, tool, text);
    return relative(root, target).split(sep).join("/");
  } catch (error) {
    if (!isReadOnlyOrPermissionError(error)) {
      const code = typeof error === "object" && error !== null && "code" in error
        ? String((error as NodeJS.ErrnoException).code)
        : "";
      if (code !== "ENOENT") throw error;
    }
    const info = await lstat(resolve(workspace)).catch(() => null);
    if (info?.isSymbolicLink()) throw error;
  }

  const fallbackDirectory = await resolveOwnedDirectorySegments(
    resolveGlobalAppTempRoot(),
    ["tool-output"],
    true,
    "Tool output",
  );
  if (!fallbackDirectory) throw new Error("Global tool output directory is unavailable.");
  return writeToolOutputArtifact(fallbackDirectory, tool, text);
}

export async function boundToolOutput(
  workspace: string | undefined,
  tool: string,
  text: string,
  maxTokens = MAX_INLINE_TOOL_OUTPUT_TOKENS,
): Promise<BoundedToolOutput> {
  const truncated = truncateToTokens(
    text,
    Math.max(1, maxTokens - 64),
    MAX_INLINE_TOOL_OUTPUT_CHARS,
  );
  if (!truncated.truncated) return { content: text, truncated: false };

  const artifactPath = workspace
    ? await persistToolOutput(workspace, tool, text).catch(() => undefined)
    : undefined;
  const note = artifactPath
    ? `... [full output saved to ${artifactPath}; read it with read (offset/limit).]`
    : "... [full output is unavailable; narrow the result and try again.]";
  return {
    content: `${truncated.text}\n${note}`,
    truncated: true,
    ...(artifactPath === undefined ? {} : { artifactPath }),
  };
}

async function cleanupToolOutput(directory: string): Promise<void> {
  const cutoff = Date.now() - TOOL_OUTPUT_RETENTION_MS;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = resolve(directory, entry.name);
      try {
        if ((await stat(file)).mtimeMs < cutoff) await unlink(file);
      } catch {
        // Concurrent cleanup is safe to ignore.
      }
    }
  } catch {
    // Cleanup failure must not discard the newly written tool result.
  }
}
