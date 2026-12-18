import type { ToolApprovalRequest } from "@vibeharness/sdk";
import {
  assessCommandRisk,
  matchApprovalRule,
  previewToolDiff,
  readApprovalRules,
  isPlanDocumentWriter,
  planDocumentPaths,
  validatePlanDocumentPaths,
} from "@vibeharness/agent";
import type { ApprovalBroker } from "./approvalBroker.js";
import {
  captureApprovalTargetVersions,
  sameApprovalTargetVersions,
} from "./approvalTargets.js";

export type PermissionMode = "read-only" | "ask" | "auto" | "full";
export type SessionMode = "default" | "plan" | "goal";

export function createHostApprovalHandler(options: {
  readonly broker: ApprovalBroker;
  readonly workspaceRoot: string;
  readonly permissionModeForSession: (sessionId: string) => PermissionMode;
  readonly sessionModeForSession?: (sessionId: string) => SessionMode | Promise<SessionMode>;
}): (request: ToolApprovalRequest) => Promise<boolean> {
  return async (request) => {
    if (await options.sessionModeForSession?.(request.context.sessionId) === "plan") {
      if (!isPlanDocumentWriter(request.tool)) return false;
      const paths = planDocumentPaths(request.tool, request.arguments);
      return paths !== null && await validatePlanDocumentPaths(options.workspaceRoot, paths);
    }
    const mode = options.permissionModeForSession(request.context.sessionId);
    if (mode === "full") return true;
    if (mode === "read-only") {
      // Read-only remains the default. A user can explicitly authorize this
      // individual write/command through the same broker used by Ask mode.
      return requestWithFreshPreview(options.workspaceRoot, options.broker, request);
    }

    const args = asRecord(request.arguments);
    const command = request.tool === "exec" && typeof args.command === "string"
      ? args.command
      : undefined;
    if (mode === "auto") {
      if (command !== undefined && !assessCommandRisk(command)) return true;
      if (["write", "edit", "multi_edit", "patch", "mkdir", "delete_file", "move_file"]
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
    // Ask mode must remain suspended until the renderer returns an explicit decision.
    return requestWithFreshPreview(options.workspaceRoot, options.broker, request);
  };
}

async function requestWithFreshPreview(
  workspaceRoot: string,
  broker: ApprovalBroker,
  request: ToolApprovalRequest,
): Promise<boolean> {
  const before = await captureApprovalTargetVersions(workspaceRoot, request.tool, request.arguments);
  const preview = await previewToolDiff(workspaceRoot, request.tool, request.arguments);
  if (!await broker.request(request, preview)) return false;

  const afterFirstDecision = await captureApprovalTargetVersions(workspaceRoot, request.tool, request.arguments);
  if (sameApprovalTargetVersions(before, afterFirstDecision)) return true;

  // The user approved a preview for an older file version. Refresh the preview
  // and require a new explicit decision; never authorize a changed target by
  // carrying the first decision forward.
  const refreshedPreview = await previewToolDiff(workspaceRoot, request.tool, request.arguments);
  if (!await broker.request(request, refreshedPreview)) return false;
  const afterSecondDecision = await captureApprovalTargetVersions(workspaceRoot, request.tool, request.arguments);
  return sameApprovalTargetVersions(afterFirstDecision, afterSecondDecision);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : {};
}
