import {
  createNumericToolProgram,
  definePlugin,
  ToolCatalogToken,
  defineTool,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { captureWorkspaceMutation } from "../../context/Checkpoints/checkpoints.js";
import { recordWrite } from "../../context/ReadState/readState.js";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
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
const MAX_WRITE_BYTES = 4 * 1024 * 1024;

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function writePath(root: string, protectedRoot: string, path: string): Promise<string> {
  const target = resolve(root, path);
  if (!path.trim() || isAbsolute(path) || !within(root, target)) {
    throw new Error("Path must stay inside the task workspace.");
  }
  let actual: string;
  try { actual = await realpath(target); }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    let parentPath = dirname(target);
    let canonicalParent: string;
    while (true) {
      try { canonicalParent = await realpath(parentPath); break; }
      catch (parentError) {
        if (
          !(parentError instanceof Error &&
            "code" in parentError &&
            parentError.code === "ENOENT")
        ) {
          throw parentError;
        }
        const next = dirname(parentPath);
        if (next === parentPath) throw parentError;
        parentPath = next;
      }
    }
    actual = resolve(canonicalParent, relative(parentPath, target));
  }
  if (!within(root, actual)) throw new Error("Resolved path escapes the task workspace.");
  if (within(await realpath(protectedRoot), actual)) throw new Error("Agent implementation files are protected.");
  return target;
}

export const write = definePlugin({
  name: "@vibeharness/agent.write",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, SessionDirectoryToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const sessionsDirectory = context.get(SessionDirectoryToken);
  const sizeProgram = createNumericToolProgram({
    toolId: "write",
    operation: "set_max_write_bytes",
    setting: "maxWriteBytes",
    initialValue: 1024 * 1024,
    minimum: 1,
    maximum: MAX_WRITE_BYTES,
    constraints: [
      "New file content is limited to 1 byte through 4 MiB.",
      "Workspace containment and protected paths cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "write",
      description: "Create or replace a UTF-8 file in the task workspace. Agent implementation files are excluded.",
      inputSchema: z.object({
        path: z.string().min(1),
        folder: z.string().trim().min(1).optional(),
        content: z.string(),
      }),
      permissions: ["workspace:write"],
      taskWorkspace: true,
    },
    execute: async ({ path, folder, content }, execution) => {
      const workspaceFolders = resolvePluginWorkspaceFolders(context, root);
      const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
      const resolved = await resolveFolderPathTarget(workspaceFolders, protectedRoot, path, {
        ...(folder ? { folder } : {}),
        allowMissing: true,
        ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
      });
      const target = resolved.path;
      const existing = await readTextFile(target);
      if (!existing.ok && existing.reason !== "missing") {
        throw new Error(`The target cannot be safely replaced (${existing.reason}).`);
      }
      const updatedText = shapeTextFile(content, existing.ok ? existing.file : undefined);
      const sizeBytes = Buffer.byteLength(updatedText, "utf8");
      if (sizeBytes > sizeProgram.value()) {
        throw new Error(
          `Content exceeds the configured ${sizeProgram.value()}-byte write limit.`,
        );
      }
      await captureWorkspaceMutation({
        sessionsDirectory,
        sessionId: execution.sessionId,
        runId: execution.runId,
        workspaceRoot: resolved.canonicalFolderRoot,
        path: resolved.relativePath,
        displayPath: resolved.displayPath,
        ...(resolved.outsideWorkspace ? { outsideWorkspace: true } : {}),
        mutate: async () => {
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, updatedText, "utf8");
        },
      });
      await recordWrite(target, updatedText);
      const change = countTextChangeStats(
        existing.ok ? existing.file.originalText : null,
        updatedText,
      );
      const changed = change === undefined || change.added > 0 || change.removed > 0;
      return {
        content: `Wrote workspace file ${resolved.displayPath || path}.`,
        fileChanges: changed ? [{
          path: resolved.displayPath,
          operation: "write_file",
          ...(change === undefined ? {} : change),
        }] : [],
      };
    },
    program: sizeProgram.program,
    commitCandidate: sizeProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
