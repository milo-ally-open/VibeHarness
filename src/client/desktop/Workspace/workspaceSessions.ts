/** Prevent renderer startup/switch races from forwarding an empty workspace to Electron IPC. */
export function listWorkspaceSessionsForPath<T>(
  workspacePath: unknown,
  list: (workspacePath: string) => Promise<T[]>,
): Promise<T[]> {
  if (typeof workspacePath !== "string" || !workspacePath.trim()) return Promise.resolve([]);
  return list(workspacePath.trim());
}
