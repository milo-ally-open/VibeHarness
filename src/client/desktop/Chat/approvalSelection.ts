export type PendingApprovalIdentity = {
  readonly approvalId: string;
  readonly sessionId?: string;
  readonly sourceSessionId?: string;
  readonly workspacePath?: string;
};

/** Resolve a pending child approval from the broker's parent alias alone. */
export function pendingChildApprovalSessionId(
  approvals: readonly PendingApprovalIdentity[],
  parentSessionId: string,
  alreadyOpened: ReadonlySet<string> = new Set(),
): string | undefined {
  const approval = approvals.find((item) =>
    item.sessionId === parentSessionId
      && typeof item.sourceSessionId === "string"
      && item.sourceSessionId !== parentSessionId
      && !alreadyOpened.has(item.approvalId));
  return approval?.sourceSessionId;
}

/** Prefer the approval that blocks the conversation currently open in the UI. */
export function selectVisibleApproval<T extends PendingApprovalIdentity>(input: {
  readonly approvals: readonly T[];
  readonly workspacePath: string;
  readonly sessionId?: string;
  readonly childSessionId?: string;
  readonly sameWorkspacePath: (left: string, right: string) => boolean;
}): { readonly approval?: T; readonly queueCount: number } {
  const inWorkspace = input.approvals.filter((approval) =>
    input.sameWorkspacePath(approval.workspacePath ?? input.workspacePath, input.workspacePath));
  const sourceSessionId = (approval: PendingApprovalIdentity) =>
    approval.sourceSessionId ?? approval.sessionId;
  const approval = inWorkspace.find((item) =>
    input.childSessionId !== undefined && sourceSessionId(item) === input.childSessionId)
    ?? inWorkspace.find((item) =>
      input.sessionId !== undefined
        && item.sessionId === input.sessionId
        && typeof item.sourceSessionId === "string"
        && item.sourceSessionId !== input.sessionId)
    ?? inWorkspace.find((item) =>
      input.sessionId !== undefined && sourceSessionId(item) === input.sessionId)
    ?? inWorkspace[0]
    ?? input.approvals[0];
  return { ...(approval === undefined ? {} : { approval }), queueCount: inWorkspace.length };
}
