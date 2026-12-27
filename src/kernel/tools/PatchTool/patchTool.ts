import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { randomUUID } from "node:crypto";
import { link, mkdir, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { z } from "zod";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { captureWorkspaceMutation } from "../../context/Checkpoints/checkpoints.js";
import { forgetRead, recordWrite } from "../../context/ReadState/readState.js";
import { planPatch, type PlannedPatchFile } from "../../workspace/Patch/patch.js";
import { countTextChangeStats } from "../../workspace/Files/changeStats.js";
import {
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

const inputSchema = z.object({ patch: z.string().min(1) }).strict();

export const patchTool = definePlugin({
  name: "@vibeharness/agent.patch",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, SessionDirectoryToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const workspaceRoot = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const sessionsDirectory = context.get(SessionDirectoryToken);
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const fileCountProgram = createNumericToolProgram({
    toolId: "patch",
    operation: "set_max_files_per_call",
    setting: "maxFilesPerCall",
    initialValue: 32,
    minimum: 1,
    maximum: 32,
    constraints: [
      "A patch may change at most 32 files; the tool can be configured with a lower limit.",
      "Patch parsing, workspace containment, protected paths, validation, and rollback stay fixed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "patch",
      description: "Apply a Codex-style multi-file patch to the task workspace. "
        + "All operations are parsed and validated before any file is changed.",
      inputSchema,
      permissions: ["workspace:edit"],
      taskWorkspace: true,
    },
    execute: async ({ patch }, execution) => {
      const workspaceFolders = resolvePluginWorkspaceFolders(context, workspaceRoot);
      const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
      let plans: PlannedPatchFile[];
      try {
        if (execution.signal?.aborted) {
          throw execution.signal.reason ?? new DOMException("Patch cancelled.", "AbortError");
        }
        plans = await planPatch(workspaceFolders, protectedRoot, patch, {
          ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
        });
      } catch (error) {
        return { content: `Patch rejected; no files were changed. ${errorMessage(error)}`, isError: true };
      }
      if (plans.length > fileCountProgram.value()) {
        return {
          content: `Patch rejected; no files were changed. It exceeds the configured ${fileCountProgram.value()}-file limit.`,
          isError: true,
        };
      }

      const applied: PlannedPatchFile[] = [];
      for (const plan of plans) {
        if (execution.signal?.aborted) {
          const rollback = await restorePlans(applied, execution, sessionsDirectory);
          return {
            content: `Patch cancelled. ${rollback}`,
            isError: true,
          };
        }
        let mutationCompleted = false;
        try {
          await captureWorkspaceMutation({
            sessionsDirectory,
            sessionId: execution.sessionId,
            runId: execution.runId,
            workspaceRoot: plan.workspaceRoot,
            path: plan.relativePath,
            displayPath: plan.displayPath,
            ...(plan.outsideWorkspace ? { outsideWorkspace: true } : {}),
            mutate: async () => applyPlan(plan, () => { mutationCompleted = true; }),
          });
          applied.push(plan);
          if (plan.after === null) forgetRead(plan.target);
          else await recordWrite(plan.target);
        } catch (error) {
          const rollback = await restorePlans(
            mutationCompleted ? [...applied, plan] : applied,
            execution,
            sessionsDirectory,
          );
          return {
            content: `Patch failed at ${plan.path}. ${rollback} ${errorMessage(error)}`,
            isError: true,
          };
        }
      }

      const changed = plans.filter((plan) => plan.kind === "update").map((plan) => plan.path);
      const added = plans.filter((plan) => plan.kind === "add").map((plan) => plan.path);
      const deleted = plans.filter((plan) => plan.kind === "delete").map((plan) => plan.path);
      const fileChanges = plans.map((plan) => {
        const before = decodePatchText(plan.before);
        const after = decodePatchText(plan.after);
        const change = before === undefined || after === undefined
          ? undefined
          : countTextChangeStats(before, after);
        return {
          path: plan.path,
          operation: plan.kind === "delete"
            ? "delete_file" as const
            : plan.kind === "add"
              ? "write_file" as const
              : "edit_file" as const,
          ...(change === undefined ? {} : change),
        };
      });
      return {
        content: [
          "Patch applied.",
          ...changed.map((path) => `Updated: ${path}`),
          ...added.map((path) => `Added: ${path}`),
          ...deleted.map((path) => `Deleted: ${path}`),
        ].join("\n"),
        fileChanges,
      };
    },
    program: fileCountProgram.program,
    commitCandidate: fileCountProgram.commitCandidate,
  });

  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});

async function applyPlan(plan: PlannedPatchFile, onApplied: () => void): Promise<void> {
  if (plan.after === null) {
    await unlink(plan.target);
    onApplied();
    return;
  }
  await mkdir(dirname(plan.target), { recursive: true });
  const temporary = `${plan.target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, plan.after, {
      ...(plan.mode === undefined ? {} : { mode: plan.mode }),
    });
    if (plan.kind === "add") {
      await link(temporary, plan.target);
      onApplied();
    } else {
      await rename(temporary, plan.target);
      onApplied();
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

async function restorePlans(
  plans: readonly PlannedPatchFile[],
  execution: { readonly sessionId: string; readonly runId: string },
  sessionsDirectory: string,
): Promise<string> {
  const restored: string[] = [];
  const failed: string[] = [];
  for (const plan of [...plans].reverse()) {
    try {
      if (plan.before === null) {
        await rm(plan.target, { force: true });
        forgetRead(plan.target);
      } else {
        const before = plan.before;
        const restore = async (): Promise<void> => {
          await mkdir(dirname(plan.target), { recursive: true });
          const temporary = `${plan.target}.${randomUUID()}.rollback`;
          try {
            await writeFile(temporary, before, {
              ...(plan.mode === undefined ? {} : { mode: plan.mode }),
            });
            await rename(temporary, plan.target);
          } finally {
            await rm(temporary, { force: true });
          }
        };
        try {
          await captureWorkspaceMutation({
            sessionsDirectory,
            sessionId: execution.sessionId,
            runId: execution.runId,
            workspaceRoot: plan.workspaceRoot,
            path: plan.relativePath,
            displayPath: plan.displayPath,
            mutate: restore,
          });
        } catch {
          await restore();
        }
        await recordWrite(plan.target);
      }
      restored.push(plan.path);
    } catch {
      failed.push(plan.path);
    }
  }
  if (failed.length) return `Rollback failed for ${failed.join(", ")}; restore them manually.`;
  return restored.length ? `Rolled back: ${restored.join(", ")}.` : "No files were changed.";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function decodePatchText(value: Buffer | null): string | null | undefined {
  if (value === null) return null;
  if (value.subarray(0, 4096).includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    return undefined;
  }
}
