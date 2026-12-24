export type SubagentPermissionMode = "read-only" | "ask" | "auto" | "full";

/** Child Agents inherit their parent's permission unless explicitly overridden. */
export function resolveSubagentPermissionMode(
  override: SubagentPermissionMode | undefined,
  parent: SubagentPermissionMode,
): SubagentPermissionMode {
  return override ?? parent;
}
