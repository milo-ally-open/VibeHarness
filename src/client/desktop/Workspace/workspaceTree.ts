import type { WorkspaceEntry } from "@vibeharness/agent";

/** Return the root and currently expanded directories that need a fresh listing. */
export function workspaceDirectoriesToRefresh(
  expandedDirectories: ReadonlySet<string>,
): string[] {
  return ["", ...expandedDirectories].filter((path, index, paths) => paths.indexOf(path) === index);
}

/** Stale cached entries must stay hidden until the directory has a current listing. */
export function workspaceEntriesForRender(
  entries: readonly WorkspaceEntry[] | undefined,
  isLoading: boolean,
  hasError: boolean,
): readonly WorkspaceEntry[] | undefined {
  if (isLoading || hasError) return [];
  return entries;
}
