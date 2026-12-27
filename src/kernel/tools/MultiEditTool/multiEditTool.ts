import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  createNumericToolProgram,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { randomUUID } from "node:crypto";
import { readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { captureWorkspaceMutation } from "../../context/Checkpoints/checkpoints.js";
import { changedSinceRead, recordWrite } from "../../context/ReadState/readState.js";
import { applyTextEdit, lineOfOffset } from "../../workspace/Files/textEdit.js";
import { countTextChangeStats } from "../../workspace/Files/changeStats.js";
import {
  resolveFolderPathTarget,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_EDITS = 64;
const DEFAULT_MAX_EDITS = 16;
const BYTE_ORDER_MARK = "\uFEFF";

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({
  path: z.string().trim().min(1).optional(),
  folder: z.string().trim().min(1).optional(),
  edits: z.array(z.object({
    path: z.string().trim().min(1).optional(),
    folder: z.string().trim().min(1).optional(),
    oldText: z.string().min(1),
    newText: z.string(),
    replaceAll: z.boolean().default(false),
  }).strict()).min(1).max(MAX_EDITS),
}).strict();

interface PlannedEdit {
  readonly path: string;
  readonly folderRoot: string;
  readonly relativePath: string;
  readonly displayPath: string;
  readonly outsideWorkspace?: boolean;
  readonly target: string;
  readonly before: Buffer;
  readonly beforeText: string;
  readonly bom: boolean;
  readonly stale: boolean;
  content: string;
  count: number;
  readonly levels: Set<string>;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function editablePath(
  workspaceRoot: string,
  protectedRoot: string,
  path: string,
): Promise<string> {
  const target = resolve(workspaceRoot, path);
  if (isAbsolute(path) || !within(workspaceRoot, target)) {
    throw new Error("Path must stay inside the task workspace.");
  }
  const actual = await realpath(target);
  if (!within(workspaceRoot, actual)) {
    throw new Error("Resolved path escapes the task workspace.");
  }
  if (within(protectedRoot, actual)) {
    throw new Error("Agent implementation files are protected.");
  }
  return actual;
}

async function atomicWrite(target: string, content: Buffer): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  const permissions = (await stat(target)).mode;
  try {
    await writeFile(temporary, content, { mode: permissions });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function readEditableFile(target: string): Promise<{
  readonly bytes: Buffer;
  readonly text: string;
  readonly content: string;
  readonly bom: boolean;
}> {
  const info = await stat(target);
  if (!info.isFile()) throw new Error("The requested workspace path is not a file.");
  if (info.size > MAX_TEXT_BYTES) {
    throw new Error(`File exceeds the ${MAX_TEXT_BYTES}-byte edit limit.`);
  }
  const bytes = await readFile(target);
  if (bytes.subarray(0, 4096).includes(0)) {
    throw new Error("Binary files cannot be edited as UTF-8 text.");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("File is not valid UTF-8 and cannot be safely edited.");
  }
  const bom = text.startsWith(BYTE_ORDER_MARK);
  return {
    bytes,
    text,
    content: bom ? text.slice(1) : text,
    bom,
  };
}

function bytesFor(content: string, bom: boolean): Buffer {
  return Buffer.from(`${bom ? BYTE_ORDER_MARK : ""}${content}`, "utf8");
}

export const multiEdit = definePlugin({
  name: "@vibeharness/agent.multi-edit",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, SessionDirectoryToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const workspaceRoot = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const sessionsDirectory = context.get(SessionDirectoryToken);
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const editCountProgram = createNumericToolProgram({
    toolId: "multi_edit",
    operation: "set_max_edits_per_call",
    setting: "maxEditsPerCall",
    initialValue: DEFAULT_MAX_EDITS,
    minimum: 1,
    maximum: MAX_EDITS,
    constraints: [
      "A call is limited to 1 through 64 edits; all changes are still validated before writing.",
      "Workspace containment, rollback behavior, and protected paths cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "multi_edit",
      description: "Apply ordered exact or whitespace-tolerant edits to one or more workspace files. "
        + "All edits are validated before any file is written; write failures trigger rollback.",
      inputSchema,
      permissions: ["workspace:edit"],
      taskWorkspace: true,
    },
    execute: async ({ path: defaultPath, folder: defaultFolder, edits }, execution) => {
      if (edits.length > editCountProgram.value()) {
        return {
          content: `multi_edit accepts at most ${editCountProgram.value()} edits per call.`,
          isError: true,
        };
      }
      const workspaceFolders = resolvePluginWorkspaceFolders(context, workspaceRoot);
      const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
      const grouped = new Map<string, {
        target: string;
        path: string;
        folderRoot: string;
        relativePath: string;
        displayPath: string;
        outsideWorkspace?: boolean;
        edits: typeof edits;
      }>();
      try {
        for (let index = 0; index < edits.length; index += 1) {
          if (execution.signal?.aborted) {
            throw execution.signal.reason ?? new DOMException("Edit cancelled.", "AbortError");
          }
          const edit = edits[index]!;
          const path = edit.path ?? defaultPath;
          if (!path) throw new Error(`Edit #${index + 1} is missing a path.`);
          const folder = edit.folder ?? defaultFolder;
          const resolved = await resolveFolderPathTarget(workspaceFolders, protectedRoot, path, {
            ...(folder ? { folder } : {}),
            ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
          });
          if (!resolved.info?.isFile()) {
            throw new Error("The requested workspace path is not a file.");
          }
          const target = resolved.path;
          const key = process.platform === "win32" ? target.toLowerCase() : target;
          const existing = grouped.get(key);
          if (existing) {
            existing.edits.push(edit);
          } else {
            grouped.set(key, {
              target,
              path: resolved.displayPath,
              folderRoot: resolved.canonicalFolderRoot,
              relativePath: resolved.relativePath,
              displayPath: resolved.displayPath,
              ...(resolved.outsideWorkspace ? { outsideWorkspace: true } : {}),
              edits: [edit],
            });
          }
        }
      } catch (error) {
        return { content: `multi_edit aborted; nothing was written. ${errorMessage(error)}`, isError: true };
      }

      const plans: PlannedEdit[] = [];
      try {
        for (const group of grouped.values()) {
          const source = await readEditableFile(group.target);
          let content = source.content;
          let count = 0;
          const levels = new Set<string>();
          for (let index = 0; index < group.edits.length; index += 1) {
            const edit = group.edits[index]!;
            const outcome = applyTextEdit(content, edit.oldText, edit.newText, {
              replaceAll: edit.replaceAll,
            });
            if (!outcome.ok) {
              if (outcome.reason === "not-found") {
                throw new Error(`Edit #${index + 1} in ${group.path}: oldText was not found.`);
              }
              const lines = outcome.positions.map((position) => lineOfOffset(content, position));
              throw new Error(
                `Edit #${index + 1} in ${group.path}: oldText is not unique at lines ${lines.join(", ")}.`,
              );
            }
            content = outcome.content;
            count += outcome.count;
            levels.add(outcome.level);
          }
          if (content === source.content) continue;
          plans.push({
            path: group.path,
            folderRoot: group.folderRoot,
            relativePath: group.relativePath,
            displayPath: group.displayPath,
            ...(group.outsideWorkspace ? { outsideWorkspace: true } : {}),
            target: group.target,
            before: source.bytes,
            beforeText: source.text,
            bom: source.bom,
            stale: await changedSinceRead(group.target, source.text),
            content,
            count,
            levels,
          });
        }
      } catch (error) {
        return { content: `multi_edit aborted; nothing was written. ${errorMessage(error)}`, isError: true };
      }

      if (plans.length === 0) return { content: "multi_edit: the edits produced no changes." };

      const written: PlannedEdit[] = [];
      for (const plan of plans) {
        if (execution.signal?.aborted) {
          await rollback(written, {
            sessionsDirectory,
            sessionId: execution.sessionId,
            runId: execution.runId,
          });
          return { content: "multi_edit was cancelled; completed writes were rolled back.", isError: true };
        }
        try {
          await captureWorkspaceMutation({
            sessionsDirectory,
            sessionId: execution.sessionId,
            runId: execution.runId,
            workspaceRoot: plan.folderRoot,
            path: plan.relativePath,
            displayPath: plan.displayPath,
            ...(plan.outsideWorkspace ? { outsideWorkspace: true } : {}),
            mutate: async () => atomicWrite(plan.target, bytesFor(plan.content, plan.bom)),
          });
          written.push(plan);
          await recordWrite(plan.target, bytesFor(plan.content, plan.bom).toString("utf8"));
        } catch (error) {
          const rollbackResult = await rollback([...written, plan], {
            sessionsDirectory,
            sessionId: execution.sessionId,
            runId: execution.runId,
          });
          return {
            content: `multi_edit failed at ${plan.path}. ${rollbackResult} ${errorMessage(error)}`,
            isError: true,
          };
        }
      }

      const lines = [`multi_edit: ${plans.length} files updated`];
      for (const plan of plans) {
        lines.push(`- ${plan.path} (${plan.count} replacement${plan.count === 1 ? "" : "s"})`);
        const tolerantLevels = [...plan.levels].filter((level) => level !== "exact");
        if (tolerantLevels.length) lines.push(`  matched with ${tolerantLevels.join(", ")} tolerance`);
      }
      const staleFiles = plans.filter((plan) => plan.stale).map((plan) => plan.path);
      if (staleFiles.length) {
        lines.push(`Files changed since the last read: ${staleFiles.join(", ")}.`);
      }
      lines.push("Files are up to date; no need to re-read.");
      return {
        content: lines.join("\n"),
        fileChanges: plans.map((plan) => ({
          path: plan.displayPath,
          operation: "edit_file" as const,
          ...countTextChangeStats(
            plan.bom ? plan.beforeText.slice(1) : plan.beforeText,
            plan.content,
          ),
        })),
      };
    },
    program: editCountProgram.program,
    commitCandidate: editCountProgram.commitCandidate,
  });

  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});

async function rollback(
  plans: readonly PlannedEdit[],
  checkpoint: {
    readonly sessionsDirectory: string;
    readonly sessionId: string;
    readonly runId: string;
  },
): Promise<string> {
  const restored: string[] = [];
  const failed: string[] = [];
  for (const plan of [...plans].reverse()) {
    try {
      const current = await readFile(plan.target);
      if (!current.equals(plan.before)) {
        try {
          await captureWorkspaceMutation({
            ...checkpoint,
            workspaceRoot: plan.folderRoot,
            path: plan.relativePath,
            displayPath: plan.displayPath,
            mutate: async () => atomicWrite(plan.target, plan.before),
          });
        } catch {
          const latest = await readFile(plan.target);
          if (!latest.equals(plan.before)) await atomicWrite(plan.target, plan.before);
        }
      }
      await recordWrite(plan.target, plan.beforeText);
      if (!current.equals(plan.before)) restored.push(plan.path);
    } catch {
      failed.push(plan.path);
    }
  }
  if (failed.length) return `Rollback failed for ${failed.join(", ")}; restore them manually.`;
  const settled = plans.length === 0 ? [] : restored;
  if (settled.length === 0) return "No workspace files were changed.";
  return `Rolled back: ${settled.join(", ")}.`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
