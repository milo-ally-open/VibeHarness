import type { ToolApprovalRequest } from "@vibeharness/sdk";
import {
  assessCommandRisk,
  matchApprovalRule,
  previewToolDiff,
  readApprovalRules,
  type WorkspaceFolderEntry,
} from "@vibeharness/agent";
import type { ApprovalBroker } from "./approvalBroker.js";
import {
  captureApprovalTargetVersions,
  sameApprovalTargetVersions,
} from "./approvalTargets.js";

export type PermissionMode = "read-only" | "ask" | "auto" | "full";
export type SessionMode = "default" | "plan" | "goal" | "learn";

export function createHostApprovalHandler(options: {
  readonly broker: ApprovalBroker;
  readonly workspaceRoot: string;
  readonly workspaceFolders?: () => readonly WorkspaceFolderEntry[];
  readonly permissionModeForSession: (sessionId: string) => PermissionMode | Promise<PermissionMode>;
  readonly sessionModeForSession?: (sessionId: string) => SessionMode | Promise<SessionMode>;
  readonly denyWithoutPromptForSession?: (sessionId: string) => boolean;
}): (request: ToolApprovalRequest) => Promise<boolean> {
  const resolveTarget = (): string | readonly WorkspaceFolderEntry[] => {
    const folders = options.workspaceFolders?.();
    return folders && folders.length > 0 ? folders : options.workspaceRoot;
  };
  return async (request) => {
    if (await options.sessionModeForSession?.(request.context.sessionId) === "plan") {
      // Read-only research does not request approval. Anything that reaches the
      // approval broker in plan mode is a mutation and must remain blocked.
      return false;
    }
    const mode = await options.permissionModeForSession(request.context.sessionId);
    const denyWithoutPrompt = await options.denyWithoutPromptForSession?.(request.context.sessionId) ?? false;
    if (mode === "full") return true;
    if (mode === "read-only") {
      if (denyWithoutPrompt) return false;
      // Read-only remains the default. A user can explicitly authorize this
      // individual write/command through the same broker used by Ask mode.
      return requestWithFreshPreview(resolveTarget(), options.broker, request);
    }

    const args = asRecord(request.arguments);
    const command = request.tool === "exec" && typeof args.command === "string"
      ? args.command
      : undefined;
    if (mode === "auto") {
      if (command !== undefined && !assessCommandRisk(command)) return true;
      if (["write", "edit", "multi_edit", "patch", "mkdir", "delete_file", "move_file", "distill_skill"]
        .includes(request.tool)) return true;
    }
    if (command !== undefined && !assessCommandRisk(command)) {
      try {
        const rules = await readApprovalRules(options.workspaceRoot);
        if (matchApprovalRule(rules, { tool: request.tool, command })) return true;
      } catch {
        // Invalid or unsafe rule storage falls back to interactive approval.
      }
    }
    if (denyWithoutPrompt) return false;
    // Ask mode must remain suspended until the renderer returns an explicit decision.
    return requestWithFreshPreview(resolveTarget(), options.broker, request);
  };
}

async function requestWithFreshPreview(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  broker: ApprovalBroker,
  request: ToolApprovalRequest,
): Promise<boolean> {
  const before = await captureApprovalTargetVersions(workspaceOrFolders, request.tool, request.arguments);
  const preview = await previewToolDiff(workspaceOrFolders, request.tool, request.arguments);
  if (!await broker.request(request, preview)) return false;

  const afterFirstDecision = await captureApprovalTargetVersions(workspaceOrFolders, request.tool, request.arguments);
  if (sameApprovalTargetVersions(before, afterFirstDecision)) return true;

  // The user approved a preview for an older file version. Refresh the preview
  // and require a new explicit decision; never authorize a changed target by
  // carrying the first decision forward.
  const refreshedPreview = await previewToolDiff(workspaceOrFolders, request.tool, request.arguments);
  if (!await broker.request(request, refreshedPreview)) return false;
  const afterSecondDecision = await captureApprovalTargetVersions(workspaceOrFolders, request.tool, request.arguments);
  return sameApprovalTargetVersions(afterFirstDecision, afterSecondDecision);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : {};
}
