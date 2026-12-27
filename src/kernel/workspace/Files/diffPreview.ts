import { lstat, realpath } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { applyTextEdit } from "./textEdit.js";
import { readTextFile, shapeTextFile } from "./textFile.js";
import { resolveWorkspacePath } from "./workspacePath.js";
import {
  buildWorkspaceFolderEntries,
  resolveFolderPathTarget,
  type WorkspaceFolderEntry,
} from "../Folders/workspaceFolders.js";
import { planPatch } from "../Patch/patch.js";

const MAX_DIFF_CHARS = 20_000;
const MAX_DIFF_CELLS = 4_000_000;
const DIFF_CONTEXT_LINES = 3;
type DiffLine = { readonly marker: " " | "+" | "-"; readonly text: string };

export async function previewToolDiff(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  tool: string,
  input: unknown,
): Promise<string | undefined> {
  const args = asRecord(input);
  const folders = typeof workspaceOrFolders === "string"
    ? buildWorkspaceFolderEntries([workspaceOrFolders])
    : workspaceOrFolders;
  if (!folders.length) return undefined;
  const anchorRoot = folders[0]!.path;
  const protectedRoot = resolve(dirname(anchorRoot), ".vibeharness-preview-protected");
  const topFolder = typeof args.folder === "string" && args.folder.trim() ? args.folder : undefined;
  try {
    if (tool === "write") {
      const target = await safeTextTarget(folders, protectedRoot, args.path, topFolder, true);
      const existing = await readTextFile(target.path);
      if (!existing.ok && existing.reason !== "missing") return undefined;
      const before = existing.ok ? existing.file.originalText : "";
      const after = shapeTextFile(
        typeof args.content === "string" ? args.content : "",
        existing.ok ? existing.file : undefined,
      );
      return renderDiff(target.label, before, after);
    }

    if (tool === "edit") {
      return await previewEdit(
        folders,
        protectedRoot,
        args.path,
        topFolder,
        args.oldText,
        args.newText,
      );
    }

    if (tool === "multi_edit") {
      const edits = Array.isArray(args.edits) ? args.edits : [];
      const groups = new Map<string, { target: string; label: string; edits: Record<string, unknown>[] }>();
      for (const item of edits) {
        const edit = asRecord(item);
        const path = edit.path ?? args.path;
        const editFolder = typeof edit.folder === "string" && edit.folder.trim() ? edit.folder : topFolder;
        const target = await safeTextTarget(folders, protectedRoot, path, editFolder, false);
        const key = process.platform === "win32" ? target.path.toLowerCase() : target.path;
        const group = groups.get(key) ?? { target: target.path, label: target.label, edits: [] };
        group.edits.push(edit);
        groups.set(key, group);
      }
      const sections: string[] = [];
      for (const group of groups.values()) {
        const source = await readTextFile(group.target);
        if (!source.ok) return undefined;
        let after = source.file.content;
        for (const edit of group.edits) {
          const result = applyTextEdit(
            after,
            stringValue(edit.oldText),
            stringValue(edit.newText),
            { replaceAll: edit.replaceAll === true },
          );
          if (!result.ok) return undefined;
          after = result.content;
        }
        sections.push(renderDiff(
          group.label,
          source.file.originalText,
          shapeTextFile(after, source.file),
        ));
      }
      return sections.filter(Boolean).join("\n\n") || undefined;
    }

    if (tool === "delete_file") {
      const target = await safeTarget(folders, protectedRoot, args.path, topFolder, false);
      const info = await lstat(target.path);
      if (info.isSymbolicLink()) return `Delete symbolic link ${String(args.path)}.`;
      const source = await readTextFile(target.path);
      if (!source.ok) return `Delete ${String(args.path)} (binary or non-text file).`;
      return renderDiff(target.label, source.file.originalText, "");
    }

    if (tool === "move_file") {
      const fromFolder = typeof args.fromFolder === "string" && args.fromFolder.trim()
        ? args.fromFolder
        : topFolder;
      const toFolder = typeof args.toFolder === "string" && args.toFolder.trim()
        ? args.toFolder
        : topFolder;
      const sourceResolved = await safeTarget(folders, protectedRoot, args.from, fromFolder, false);
      const targetResolved = await safeTarget(folders, protectedRoot, args.to, toFolder, true);
      const sourceInfo = await lstat(sourceResolved.path);
      if (sourceInfo.isSymbolicLink()) return `Move symbolic link ${String(args.from)} → ${String(args.to)}.`;
      const source = await readTextFile(sourceResolved.path);
      const targetInfo = await lstat(targetResolved.path).catch(() => undefined);
      if (targetInfo?.isSymbolicLink()) return `Move ${String(args.from)} → ${String(args.to)}.`;
      const target = await readTextFile(targetResolved.path);
      const from = sourceResolved.label;
      const to = targetResolved.label;
      if (!source.ok) return `Move ${String(args.from)} → ${String(args.to)}.`;
      const targetText = target.ok ? target.file.originalText : "";
      return [
        renderDiff(from, source.file.originalText, ""),
        renderDiff(to, targetText, source.file.originalText),
      ].filter(Boolean).join("\n\n") || undefined;
    }

    if (tool === "patch") {
      const plans = await planPatch(
        folders,
        protectedRoot,
        stringValue(args.patch),
      );
      const sections: string[] = [];
      for (const plan of plans) {
        const before = plan.before ? await decodeText(plan.before) : "";
        const after = plan.after ? await decodeText(plan.after) : "";
        if (before === undefined || after === undefined) {
          sections.push(`${plan.kind}: ${plan.displayPath} (binary content)`);
        } else {
          sections.push(renderDiff(plan.displayPath, before, after));
        }
      }
      return sections.filter(Boolean).join("\n\n") || undefined;
    }
  } catch {
    // Preview is advisory; an unavailable preview never changes the approval flow.
  }
  return undefined;
}

async function previewEdit(
  folders: readonly WorkspaceFolderEntry[],
  protectedRoot: string,
  path: unknown,
  folder: string | undefined,
  oldText: unknown,
  newText: unknown,
): Promise<string | undefined> {
  const target = await safeTextTarget(folders, protectedRoot, path, folder, false);
  const source = await readTextFile(target.path);
  if (!source.ok) return undefined;
  const result = applyTextEdit(
    source.file.content,
    stringValue(oldText),
    stringValue(newText),
  );
  if (!result.ok) return undefined;
  return renderDiff(
    target.label,
    source.file.originalText,
    shapeTextFile(result.content, source.file),
  );
}

async function safeTarget(
  folders: readonly WorkspaceFolderEntry[],
  protectedRoot: string,
  path: unknown,
  folder: string | undefined,
  allowMissing: boolean,
): Promise<{ readonly path: string; readonly label: string }> {
  if (typeof path !== "string") throw new Error("Missing workspace path.");
  const resolved = await resolveFolderPathTarget(folders, protectedRoot, path, {
    ...(folder ? { folder } : {}),
    allowMissing,
  });
  return {
    path: resolved.path,
    label: resolved.displayPath || relative(resolved.canonicalFolderRoot, resolved.path),
  };
}

async function safeTextTarget(
  folders: readonly WorkspaceFolderEntry[],
  protectedRoot: string,
  path: unknown,
  folder: string | undefined,
  allowMissing: boolean,
): Promise<{ readonly path: string; readonly label: string }> {
  const resolved = await resolveFolderPathTarget(
    folders,
    protectedRoot,
    typeof path === "string" ? path : "",
    {
      ...(folder ? { folder } : {}),
      allowMissing,
    },
  );
  if (!resolved.symbolicLink) {
    return {
      path: resolved.path,
      label: resolved.displayPath || relative(resolved.canonicalFolderRoot, resolved.path),
    };
  }
  const target = await realpath(resolved.path);
  const relativeTarget = relative(resolved.canonicalFolderRoot, target);
  if (relativeTarget === ".." || relativeTarget.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
    throw new Error("Symbolic link target escapes the workspace.");
  }
  if (target === protectedRoot || target.startsWith(`${protectedRoot}${process.platform === "win32" ? "\\" : "/"}`)) {
    throw new Error("Agent implementation files are protected.");
  }
  return {
    path: target,
    label: folders.length > 1
      ? `${resolved.folder.alias}/${relativeTarget}`
      : relativeTarget,
  };
}

async function decodeText(bytes: Buffer): Promise<string | undefined> {
  if (bytes.subarray(0, 4096).includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function renderDiff(path: string, before: string, after: string): string {
  if (before === after) return "";
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  const changed = diffLines(oldLines, newLines);
  const output = [
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@",
    ...changed.map((line) => `${line.marker} ${line.text}`),
    ...(!after.endsWith("\n") && after.length ? ["\\ No newline at end of file"] : []),
  ].join("\n");
  return output.length <= MAX_DIFF_CHARS
    ? output
    : `${output.slice(0, MAX_DIFF_CHARS)}\n… diff truncated`;
}

function diffLines(before: string[], after: string[]): DiffLine[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    start += 1;
  }
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start
    && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1;
    endAfter -= 1;
  }

  const beforeMiddle = before.slice(start, endBefore);
  const afterMiddle = after.slice(start, endAfter);
  const result: DiffLine[] = [];
  pushLeadingContext(result, before, start);

  if (beforeMiddle.length * afterMiddle.length > MAX_DIFF_CELLS) {
    result.push({
      marker: " ",
      text: `… [diff omitted: ${beforeMiddle.length} lines removed, ${afterMiddle.length} lines added]`,
    });
  } else {
    const rows = beforeMiddle.length + 1;
    const columns = afterMiddle.length + 1;
    const table = Array.from({ length: rows }, () => new Uint32Array(columns));
    for (let row = beforeMiddle.length - 1; row >= 0; row -= 1) {
      for (let column = afterMiddle.length - 1; column >= 0; column -= 1) {
        table[row]![column] = beforeMiddle[row] === afterMiddle[column]
          ? table[row + 1]![column + 1]! + 1
          : Math.max(table[row + 1]![column]!, table[row]![column + 1]!);
      }
    }
    let row = 0;
    let column = 0;
    while (row < beforeMiddle.length && column < afterMiddle.length) {
      if (beforeMiddle[row] === afterMiddle[column]) {
        result.push({ marker: " ", text: beforeMiddle[row]! });
        row += 1;
        column += 1;
      } else if (table[row + 1]![column]! >= table[row]![column + 1]!) {
        result.push({ marker: "-", text: beforeMiddle[row++]! });
      } else {
        result.push({ marker: "+", text: afterMiddle[column++]! });
      }
    }
    while (row < beforeMiddle.length) result.push({ marker: "-", text: beforeMiddle[row++]! });
    while (column < afterMiddle.length) result.push({ marker: "+", text: afterMiddle[column++]! });
  }

  pushTrailingContext(result, before, endBefore);
  return result;
}

function pushLeadingContext(result: DiffLine[], lines: string[], upto: number): void {
  const hidden = upto - DIFF_CONTEXT_LINES;
  if (hidden > 0) {
    result.push({ marker: " ", text: `… ${hidden} unchanged lines …` });
    for (let index = hidden; index < upto; index += 1) {
      result.push({ marker: " ", text: lines[index]! });
    }
    return;
  }
  for (let index = 0; index < upto; index += 1) {
    result.push({ marker: " ", text: lines[index]! });
  }
}

function pushTrailingContext(result: DiffLine[], lines: string[], from: number): void {
  const remaining = lines.length - from;
  const visible = Math.min(remaining, DIFF_CONTEXT_LINES);
  for (let index = from; index < from + visible; index += 1) {
    result.push({ marker: " ", text: lines[index]! });
  }
  if (remaining > visible) {
    result.push({ marker: " ", text: `… ${remaining - visible} unchanged lines …` });
  }
}

function splitLines(content: string): string[] {
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}
