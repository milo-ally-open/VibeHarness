export type HostPermissionMode = "read-only" | "ask" | "auto" | "full";

/** Resolve the nearest explicit permission along the parent chain. */
export function sessionToolPermissionMode(
  sessionId: string,
  permissionModes: ReadonlyMap<string, HostPermissionMode>,
  parentSessionId: (id: string) => string | undefined = () => undefined,
): HostPermissionMode {
  const visited = new Set<string>();
  let current: string | undefined = sessionId;
  while (current !== undefined && !visited.has(current)) {
    visited.add(current);
    const mode = permissionModes.get(current);
    if (mode !== undefined) return mode;
    current = parentSessionId(current);
  }
  return "ask";
}
