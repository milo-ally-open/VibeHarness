/** Return the root and currently expanded directories that need a fresh listing. */
export function workspaceDirectoriesToRefresh(
  expandedDirectories: ReadonlySet<string>,
): string[] {
  return ["", ...expandedDirectories].filter((path, index, paths) => paths.indexOf(path) === index);
}
