import {
  createNumericToolProgram,
  definePlugin,
  ToolCatalogToken,
  defineTool,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { captureWorkspaceMutation } from "../../context/Checkpoints/checkpoints.js";
import {
  changedSinceRead,
  recordWrite,
} from "../../context/ReadState/readState.js";
import { realpath, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { applyTextEdit, lineOfOffset } from "../../workspace/Files/textEdit.js";
import { readTextFile, shapeTextFile } from "../../workspace/Files/textFile.js";
import { countTextChangeStats } from "../../workspace/Files/changeStats.js";
import {
  resolveFolderPathTarget,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";
import { z } from "zod";

const configSchema = z.object({ workspaceRoot: z.string().min(1), protectedRoot: z.string().min(1) });
const MAX_REPLACEMENT_BYTES = 1024 * 1024;

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function editablePath(root: string, protectedRoot: string, path: string): Promise<string> {
  const target = resolve(root, path);
  if (isAbsolute(path) || !within(root, target)) throw new Error("Path must stay inside the task workspace.");
  const actual = await realpath(target);
  if (!within(root, actual)) throw new Error("Resolved path escapes the task workspace.");
  if (within(await realpath(protectedRoot), actual)) {
    throw new Error("Agent implementation files are protected.");
  }
  return actual;
}

export const edit = definePlugin({
  name: "@vibeharness/agent.edit",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, SessionDirectoryToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const sessionsDirectory = context.get(SessionDirectoryToken);
  const replacementProgram = createNumericToolProgram({
    toolId: "edit",
    operation: "set_max_replacement_bytes",
    setting: "maxReplacementBytes",
    initialValue: 64 * 1024,
    minimum: 1,
    maximum: MAX_REPLACEMENT_BYTES,
    constraints: [
      "Each replacement is limited to 1 byte through 1 MiB.",
      "Workspace containment, exact-match semantics, and protected paths cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "edit",
      description: [
        "Replace one exact text occurrence in a task workspace file.",
        "Agent implementation files are excluded.",
      ].join(" "),
      inputSchema: z.object({
        path: z.string().min(1),
        folder: z.string().trim().min(1).optional(),
        oldText: z.string().min(1),
        newText: z.string(),
      }),
      permissions: ["workspace:edit"],
      taskWorkspace: true,
    },
    execute: async ({ path, folder, oldText, newText }, execution) => {
      const replacementBytes = Buffer.byteLength(newText, "utf8");
      if (replacementBytes > replacementProgram.value()) {
        throw new Error(
          `Replacement exceeds the configured ${replacementProgram.value()}-byte limit.`,
        );
      }
      const workspaceFolders = resolvePluginWorkspaceFolders(context, root);
      const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
      const resolved = await resolveFolderPathTarget(workspaceFolders, protectedRoot, path, {
        ...(folder ? { folder } : {}),
        ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
      });
      const target = resolved.path;
      const source = await readTextFile(target);
      if (!source.ok) {
        throw new Error(`The target cannot be safely edited (${source.reason}).`);
      }
      const content = source.file.content;
      const stale = await changedSinceRead(target, source.file.originalText);
      const outcome = applyTextEdit(content, oldText, newText);
      if (!outcome.ok && outcome.reason === "not-found") {
        throw new Error("The requested text was not found. Re-read the target region and retry.");
      }
      if (!outcome.ok) {
        const locations = outcome.positions
          .map((position) => `line ${lineOfOffset(content, position)}`)
          .join(", ");
        throw new Error(`The requested text is not unique (${locations}); provide more context.`);
      }
      const updatedText = shapeTextFile(outcome.content, source.file);
      await captureWorkspaceMutation({
        sessionsDirectory,
        sessionId: execution.sessionId,
        runId: execution.runId,
        workspaceRoot: resolved.canonicalFolderRoot,
        path: resolved.relativePath,
        displayPath: resolved.displayPath,
        ...(resolved.outsideWorkspace ? { outsideWorkspace: true } : {}),
        mutate: async () => {
          await writeFile(target, updatedText, "utf8");
        },
      });
      await recordWrite(target, updatedText);
      const change = countTextChangeStats(source.file.originalText, updatedText);
      const changed = change === undefined || change.added > 0 || change.removed > 0;
      return {
        content: [
          `Edited workspace file ${resolved.displayPath || path}.`,
          ...(outcome.level === "exact"
            ? []
            : [`Matched with ${outcome.level} tolerance.`]),
          ...(stale
            ? ["The file changed on disk since your last read; the edit used the current content."]
            : []),
        ].join("\n"),
        fileChanges: changed ? [{
          path: resolved.displayPath,
          operation: "edit_file",
          ...(change === undefined ? {} : change),
        }] : [],
      };
    },
    program: replacementProgram.program,
    commitCandidate: replacementProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
