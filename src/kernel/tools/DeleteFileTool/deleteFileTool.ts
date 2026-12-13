import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { lstat, realpath, unlink } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { z } from "zod";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { captureWorkspaceMutation } from "../../context/Checkpoints/checkpoints.js";
import { forgetRead } from "../../context/ReadState/readState.js";
import { resolveWorkspacePath } from "../../workspace/Files/workspacePath.js";
import { readTextFile } from "../../workspace/Files/textFile.js";
import { countTextChangeStats } from "../../workspace/Files/changeStats.js";

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({ path: z.string().trim().min(1) }).strict();

export const deleteFile = definePlugin({
  name: "@vibeharness/agent.delete-file",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, SessionDirectoryToken],
}, async (context) => {
  const workspaceRoot = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const sessionsDirectory = context.get(SessionDirectoryToken);
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const pathLengthProgram = createNumericToolProgram({
    toolId: "delete_file",
    operation: "set_max_path_length",
    setting: "maxPathLength",
    initialValue: 1024,
    minimum: 1,
    maximum: 8192,
    constraints: [
      "Workspace-relative paths are limited to 1 through 8192 characters.",
      "The tool still deletes only files or symlink entries and keeps its workspace and protected-root guards.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "delete_file",
      description: "Delete one workspace file or symbolic link. Directories are not supported.",
      inputSchema,
      permissions: ["workspace:delete"],
      taskWorkspace: true,
    },
    execute: async ({ path }, execution) => {
      try {
        if (path.length > pathLengthProgram.value()) {
          throw new Error(`Path exceeds the configured ${pathLengthProgram.value()}-character limit.`);
        }
        const resolved = await resolveWorkspacePath(workspaceRoot, protectedRoot, path);
        const info = resolved.info ?? await lstat(resolved.path);
        if (info.isDirectory() || (!info.isFile() && !resolved.symbolicLink)) {
          return {
            content: "delete_file only deletes files and symbolic links; directories are not supported.",
            isError: true,
          };
        }
        const source = resolved.symbolicLink ? undefined : await readTextFile(resolved.path);
        await captureWorkspaceMutation({
          sessionsDirectory,
          sessionId: execution.sessionId,
          runId: execution.runId,
          workspaceRoot,
          path: relative(workspaceRoot, resolved.path),
          mutate: () => unlink(resolved.path),
        });
        forgetRead(resolved.path);
        const change = source?.ok
          ? countTextChangeStats(source.file.originalText, null)
          : undefined;
        return {
          content: `Deleted ${path}.`,
          fileChanges: [{
            path: relative(workspaceRoot, resolved.path).split(sep).join("/"),
            operation: "delete_file",
            ...(change === undefined ? {} : change),
          }],
        };
      } catch (error) {
        return { content: `delete_file failed. ${errorMessage(error)}`, isError: true };
      }
    },
    program: pathLengthProgram.program,
    commitCandidate: pathLengthProgram.commitCandidate,
  });

  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
