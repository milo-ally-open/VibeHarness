type RepositoryCandidate = {
  readonly folderId: string;
  readonly isRepo: boolean;
};

/** Preserve an explicit folder selection even when it has no Git repository. */
export function resolveGitFolderSelection(
  folders: readonly RepositoryCandidate[],
  requested?: string,
): string {
  if (requested && folders.some((folder) => folder.folderId === requested)) return requested;
  return folders.find((folder) => folder.isRepo)?.folderId ?? folders[0]?.folderId ?? "";
}
