export type HostPermissionMode = "read-only" | "ask" | "auto" | "full";

/** Child sessions default to a host approval prompt; explicit child settings win. */
export function sessionToolPermissionMode(
  sessionId: string,
  permissionModes: ReadonlyMap<string, HostPermissionMode>,
): HostPermissionMode {
  return permissionModes.get(sessionId) ?? "ask";
}
