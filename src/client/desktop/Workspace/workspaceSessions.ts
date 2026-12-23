/** Prevent renderer startup/switch races from forwarding an empty workspace to Electron IPC. */
export function listWorkspaceSessionsForPath<T>(
  workspacePath: unknown,
  list: (workspacePath: string) => Promise<T[]>,
): Promise<T[]> {
  if (typeof workspacePath !== "string" || !workspacePath.trim()) return Promise.resolve([]);
  return list(workspacePath.trim());
}

/** Never render an inactive workspace cache as the active workspace's session list. */
export function workspaceSessionList<T>(
  isActiveWorkspace: boolean,
  activeSessions: readonly T[],
  cachedSessions: readonly T[] | undefined,
): readonly T[] {
  return isActiveWorkspace ? activeSessions : cachedSessions ?? [];
}

/** Keep the session the user just clicked visible while a workspace snapshot catches up. */
export function mergeWorkspaceSessionSnapshot<T extends { readonly id: string }>(
  snapshot: readonly T[],
  selected: T | undefined,
): T[] {
  if (!selected || snapshot.some((item) => item.id === selected.id)) return [...snapshot];
  return [selected, ...snapshot];
}

/** Ignore older sidebar reads that finish after a newer refresh or session creation. */
export function createWorkspaceSessionSnapshotGate() {
  const revisions = new Map<string, number>();
  return {
    begin(workspacePath: string): number {
      const revision = (revisions.get(workspacePath) ?? 0) + 1;
      revisions.set(workspacePath, revision);
      return revision;
    },
    isCurrent(workspacePath: string, revision: number): boolean {
      return revisions.get(workspacePath) === revision;
    },
  };
}
