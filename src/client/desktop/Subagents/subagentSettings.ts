export type SubagentPermissionMode = "read-only" | "ask" | "auto" | "full";

/** Child Agents ask before mutations unless a child-specific override is set. */
export function resolveSubagentPermissionMode(
  override: SubagentPermissionMode | undefined,
): SubagentPermissionMode {
  return override ?? "ask";
}
