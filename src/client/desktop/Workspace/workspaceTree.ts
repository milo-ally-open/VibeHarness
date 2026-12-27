import type { WorkspaceEntry } from "@vibeharness/agent";

export interface WorkspaceTreeFolder {
  readonly id: string;
  readonly alias: string;
  readonly path: string;
}

export function encodeFolderTreeKey(
  folderId: string,
  relPath: string,
  multiFolder: boolean,
): string {
  return multiFolder ? `${folderId}::${relPath}` : relPath;
}

export function decodeFolderTreeKey(
  key: string,
  folders: readonly WorkspaceTreeFolder[],
): { readonly folder: WorkspaceTreeFolder | undefined; readonly relPath: string } {
  const sepIndex = key.indexOf("::");
  if (sepIndex >= 0) {
    const folderId = key.slice(0, sepIndex);
    const relPath = key.slice(sepIndex + 2);
    return {
      folder: folders.find((item) => item.id === folderId) ?? folders[0],
      relPath,
    };
  }
  const normalized = key.replace(/\\/g, "/");
  if (folders.length > 1) {
    for (const folder of folders) {
      if (normalized === folder.alias) return { folder, relPath: "" };
      const prefix = `${folder.alias}/`;
      if (normalized.startsWith(prefix)) {
        return { folder, relPath: normalized.slice(prefix.length) };
      }
    }
  }
  return { folder: folders[0], relPath: key };
}

export function workspaceMultiDirectoriesToRefresh(
  expandedDirectories: ReadonlySet<string>,
  folders: readonly WorkspaceTreeFolder[],
): string[] {
  if (folders.length <= 1) {
    return workspaceDirectoriesToRefresh(expandedDirectories);
  }
  const roots = folders.map((folder) => encodeFolderTreeKey(folder.id, "", true));
  const combined = [...roots, ...expandedDirectories];
  return combined.filter((path, index) => combined.indexOf(path) === index);
}

/** Return the root and currently expanded directories that need a fresh listing. */
export function workspaceDirectoriesToRefresh(
  expandedDirectories: ReadonlySet<string>,
): string[] {
  return ["", ...expandedDirectories].filter((path, index, paths) => paths.indexOf(path) === index);
}

export interface WorkspaceTabMeta {
  readonly path: string;
  readonly name: string;
  readonly relPath: string;
  readonly display: string;
  readonly folderAlias?: string;
  readonly disambiguator?: string;
}

/** Build compact tab labels that only add folder/parent disambiguators when filenames collide. */
export function buildWorkspaceTabLabels(
  tabPaths: readonly string[],
  folders: readonly WorkspaceTreeFolder[],
): WorkspaceTabMeta[] {
  const multiFolder = folders.length > 1;
  const baseItems = tabPaths.map((tabPath) => {
    const decoded = decodeFolderTreeKey(tabPath, folders);
    const normalizedRel = decoded.relPath.replace(/\\/g, "/");
    const slashIndex = normalizedRel.lastIndexOf("/");
    const name = slashIndex >= 0 ? normalizedRel.slice(slashIndex + 1) : normalizedRel;
    const parentDir = slashIndex > 0 ? normalizedRel.slice(0, slashIndex).split("/").at(-1) : undefined;
    const folderAlias = multiFolder && decoded.folder ? decoded.folder.alias : undefined;
    const display = folderAlias ? `${folderAlias}/${normalizedRel}` : normalizedRel;
    return {
      path: tabPath,
      name,
      relPath: normalizedRel,
      display,
      parentDir,
      ...(folderAlias ? { folderAlias } : {}),
    };
  });

  const nameCounts = new Map<string, number>();
  for (const item of baseItems) {
    const key = item.name.toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return baseItems.map((item) => {
    const key = item.name.toLowerCase();
    if ((nameCounts.get(key) ?? 0) <= 1) {
      return {
        path: item.path,
        name: item.name,
        relPath: item.relPath,
        display: item.display,
        ...(item.folderAlias ? { folderAlias: item.folderAlias } : {}),
      };
    }
    const peers = baseItems.filter((peer) => peer.name.toLowerCase() === key && peer.path !== item.path);
    const sameFolderPeer = peers.some((peer) => (peer.folderAlias ?? "") === (item.folderAlias ?? ""));
    const differentFolderPeer = peers.some((peer) => (peer.folderAlias ?? "") !== (item.folderAlias ?? ""));
    let disambiguator: string | undefined;
    if (differentFolderPeer && sameFolderPeer && item.folderAlias && item.parentDir) {
      disambiguator = `${item.folderAlias}/${item.parentDir}`;
    } else if (differentFolderPeer && item.folderAlias) {
      disambiguator = item.folderAlias;
    } else if (item.parentDir) {
      disambiguator = item.parentDir;
    } else if (item.folderAlias) {
      disambiguator = item.folderAlias;
    }
    return {
      path: item.path,
      name: item.name,
      relPath: item.relPath,
      display: item.display,
      ...(item.folderAlias ? { folderAlias: item.folderAlias } : {}),
      ...(disambiguator ? { disambiguator } : {}),
    };
  });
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
