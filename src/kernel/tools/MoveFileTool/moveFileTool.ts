import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
} from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import {
  captureWorkspaceMutation,
  captureWorkspaceMutations,
} from "../../context/Checkpoints/checkpoints.js";
import { forgetRead, recordWrite } from "../../context/ReadState/readState.js";
import {
  sameWorkspacePath,
  type ResolvedWorkspacePath,
} from "../../workspace/Files/workspacePath.js";
import {
  resolveFolderPathTarget,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";
import { readTextFile } from "../../workspace/Files/textFile.js";
import { countTextChangeStats } from "../../workspace/Files/changeStats.js";

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({
  from: z.string().trim().min(1),
  to: z.string().trim().min(1),
  fromFolder: z.string().trim().min(1).optional(),
  toFolder: z.string().trim().min(1).optional(),
  folder: z.string().trim().min(1).optional(),
  overwrite: z.boolean().default(false),
}).strict();

export const moveFile = definePlugin({
  name: "@vibeharness/agent.move-file",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, SessionDirectoryToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const workspaceRoot = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const sessionsDirectory = context.get(SessionDirectoryToken);
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const pathLengthProgram = createNumericToolProgram({
    toolId: "move_file",
    operation: "set_max_path_length",
    setting: "maxPathLength",
    initialValue: 1024,
    minimum: 1,
    maximum: 8192,
    constraints: [
      "Source and destination paths are each limited to 1 through 8192 characters.",
      "Workspace containment, symlink handling, explicit overwrite, and paired rollback stay fixed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "move_file",
      description: "Move or rename a workspace file or symbolic link. "
        + "Existing destinations require overwrite=true; file bytes and line endings are preserved.",
      inputSchema,
      permissions: ["workspace:move"],
      taskWorkspace: true,
    },
    execute: async ({ from, to, fromFolder, toFolder, folder, overwrite }, execution) => {
      try {
        if (from.length > pathLengthProgram.value() || to.length > pathLengthProgram.value()) {
          throw new Error(`Paths exceed the configured ${pathLengthProgram.value()}-character limit.`);
        }
        const workspaceFolders = resolvePluginWorkspaceFolders(context, workspaceRoot);
        const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
        const resolvedFromFolder = fromFolder ?? folder;
        const resolvedToFolder = toFolder ?? folder;
        const source = await resolveFolderPathTarget(workspaceFolders, protectedRoot, from, {
          ...(resolvedFromFolder ? { folder: resolvedFromFolder } : {}),
          ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
        });
        const destination = await resolveFolderPathTarget(
          workspaceFolders,
          protectedRoot,
          to,
          {
            ...(resolvedToFolder ? { folder: resolvedToFolder } : {}),
            allowMissing: true,
            ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
          },
        );
        if (sameWorkspacePath(source.path, destination.path)) {
          return { content: "move_file source and destination are the same path.", isError: true };
        }
        if (!source.info || !isMovable(source)) {
          return {
            content: "move_file only moves regular files and symbolic links; directories are not supported.",
            isError: true,
          };
        }
        if (destination.info?.isDirectory()) {
          return { content: "move_file cannot replace a directory.", isError: true };
        }
        if (destination.info && !overwrite) {
          return { content: `${to} already exists; pass overwrite=true to replace it.`, isError: true };
        }

        const sourceRelative = source.relativePath;
        const destinationRelative = destination.relativePath;
        const sourceText = source.symbolicLink
          ? undefined
          : await readTextFile(source.path);
        const destinationText = !destination.info || destination.symbolicLink
          ? undefined
          : await readTextFile(destination.path);
        const outsideWorkspace = Boolean(source.outsideWorkspace || destination.outsideWorkspace);
        if (sameWorkspacePath(source.canonicalFolderRoot, destination.canonicalFolderRoot)) {
          await captureWorkspaceMutations({
            sessionsDirectory,
            sessionId: execution.sessionId,
            runId: execution.runId,
            workspaceRoot: source.canonicalFolderRoot,
            paths: [sourceRelative, destinationRelative],
            displayPaths: {
              [sourceRelative]: source.displayPath,
              [destinationRelative]: destination.displayPath,
            },
            ...(outsideWorkspace ? { outsideWorkspace: true } : {}),
            mutate: () => moveEntry(source, destination, overwrite),
          });
        } else {
          await captureWorkspaceMutation({
            sessionsDirectory,
            sessionId: execution.sessionId,
            runId: execution.runId,
            workspaceRoot: source.canonicalFolderRoot,
            path: sourceRelative,
            displayPath: source.displayPath,
            ...(source.outsideWorkspace ? { outsideWorkspace: true } : {}),
            mutate: () => captureWorkspaceMutation({
              sessionsDirectory,
              sessionId: execution.sessionId,
              runId: execution.runId,
              workspaceRoot: destination.canonicalFolderRoot,
              path: destinationRelative,
              displayPath: destination.displayPath,
              ...(destination.outsideWorkspace ? { outsideWorkspace: true } : {}),
              mutate: () => moveEntry(source, destination, overwrite),
            }),
          });
        }
        forgetRead(source.path);
        await recordWrite(destination.path);
        const sourceChange = sourceText?.ok
          ? countTextChangeStats(sourceText.file.originalText, null)
          : undefined;
        const destinationChange = sourceText?.ok
          ? countTextChangeStats(
            destinationText?.ok ? destinationText.file.originalText : null,
            sourceText.file.originalText,
          )
          : undefined;
        return {
          content: `Moved ${from} to ${to}.`,
          fileChanges: [
            {
              path: source.displayPath,
              operation: "move_file" as const,
              ...(sourceChange === undefined ? {} : sourceChange),
            },
            {
              path: destination.displayPath,
              operation: "move_file" as const,
              ...(destinationChange === undefined ? {} : destinationChange),
            },
          ],
        };
      } catch (error) {
        return { content: `move_file failed. ${errorMessage(error)}`, isError: true };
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

function isMovable(path: ResolvedWorkspacePath): boolean {
  return path.symbolicLink || path.info?.isFile() === true;
}

async function moveEntry(
  source: ResolvedWorkspacePath,
  destination: ResolvedWorkspacePath,
  overwrite: boolean,
): Promise<void> {
  await mkdir(dirname(destination.path), { recursive: true });
  const backup = destination.info && overwrite
    ? `${destination.path}.${randomUUID()}.backup`
    : undefined;
  if (backup) await rename(destination.path, backup);

  let destinationCreated = false;
  let sourceRemoved = false;
  try {
    try {
      await rename(source.path, destination.path);
      destinationCreated = true;
      sourceRemoved = true;
    } catch (error) {
      if (!isCrossDevice(error)) throw error;
      await copyEntry(source, destination.path);
      destinationCreated = true;
      await unlink(source.path);
      sourceRemoved = true;
    }
    if (backup) await rm(backup, { force: true });
  } catch (error) {
    const rollbackFailures: string[] = [];
    if (sourceRemoved && destinationCreated) {
      try {
        await moveEntryBack(destination.path, source.path, source.symbolicLink);
      } catch (rollbackError) {
        rollbackFailures.push(`source restore failed: ${errorMessage(rollbackError)}`);
      }
    }
    if (destinationCreated && (!sourceRemoved || rollbackFailures.length > 0)) {
      try {
        await unlink(destination.path);
      } catch (rollbackError) {
        rollbackFailures.push(`destination cleanup failed: ${errorMessage(rollbackError)}`);
      }
    }
    if (backup && rollbackFailures.length === 0) {
      try {
        await rename(backup, destination.path);
      } catch (rollbackError) {
        rollbackFailures.push(`destination restore failed: ${errorMessage(rollbackError)}`);
      }
    }
    if (rollbackFailures.length) {
      throw new Error(`${errorMessage(error)}; rollback incomplete: ${rollbackFailures.join("; ")}`);
    }
    throw error;
  }
}

async function copyEntry(source: ResolvedWorkspacePath, destination: string): Promise<void> {
  if (source.symbolicLink) {
    const target = await readlink(source.path);
    const targetInfo = await stat(source.path).catch(() => undefined);
    await symlink(target, destination, targetInfo?.isDirectory() ? "dir" : "file");
    return;
  }
  await copyFile(source.path, destination, constants.COPYFILE_EXCL);
  await chmod(destination, source.info!.mode);
}

async function moveEntryBack(
  source: string,
  destination: string,
  symbolicLink: boolean,
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true });
  try {
    await rename(source, destination);
  } catch (error) {
    if (!isCrossDevice(error)) throw error;
    const info = await lstat(source);
    const entry = { path: source, info, symbolicLink };
    await copyEntry(entry, destination);
    await unlink(source);
  }
}

function isCrossDevice(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EXDEV";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
