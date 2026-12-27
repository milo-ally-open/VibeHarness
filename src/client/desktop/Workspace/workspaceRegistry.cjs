const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");

function normalizeFolderPath(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return path.resolve(trimmed);
}

function folderKey(folderPath) {
  const resolved = normalizeFolderPath(folderPath);
  if (!resolved) return "";
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function hashHex(value, length) {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}

function folderId(folderPath) {
  return hashHex(folderKey(folderPath), 12);
}

function legacyWorkspaceId(folderPath) {
  return hashHex(folderKey(folderPath), 24);
}

function defaultFolderAlias(folderPath) {
  const resolved = normalizeFolderPath(folderPath);
  const base = path.basename(resolved).replace(/[\\/]/g, "").trim();
  return base || resolved.replace(/[:\\/]+/g, "") || "folder";
}

function buildFolderList(rawFolders) {
  const seenPaths = new Set();
  const usedAliases = new Set();
  const folders = [];

  for (const item of Array.isArray(rawFolders) ? rawFolders : []) {
    const rawPath = typeof item === "string" ? item : item?.path;
    const resolved = normalizeFolderPath(rawPath);
    if (!resolved) continue;
    const key = folderKey(resolved);
    if (seenPaths.has(key)) continue;
    seenPaths.add(key);

    const requestedAlias = typeof item === "object" && item !== null && typeof item.alias === "string"
      ? item.alias.replace(/[\\/]/g, "").trim()
      : "";
    const baseAlias = requestedAlias || defaultFolderAlias(resolved);
    let alias = baseAlias;
    let suffix = 2;
    while (usedAliases.has(alias.toLowerCase())) {
      alias = `${baseAlias}-${suffix}`;
      suffix += 1;
    }
    usedAliases.add(alias.toLowerCase());

    folders.push({
      id: typeof item === "object" && item !== null && typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : folderId(resolved),
      alias,
      path: resolved,
    });
  }

  return folders;
}

function normalizeWorkspaceRegistry(raw, namesMap = {}) {
  const items = Array.isArray(raw) ? raw : [];
  const workspaces = [];
  const seenIds = new Set();

  for (const item of items) {
    if (typeof item === "string") {
      const resolved = normalizeFolderPath(item);
      if (!resolved) continue;
      const id = legacyWorkspaceId(resolved);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const customName = typeof namesMap[resolved] === "string" && namesMap[resolved].trim()
        ? namesMap[resolved].trim()
        : typeof namesMap[item] === "string" && namesMap[item].trim()
          ? namesMap[item].trim()
          : "";
      const folders = buildFolderList([{ path: resolved }]);
      workspaces.push({
        id,
        name: customName || folders[0]?.alias || resolved,
        folders,
        legacyRoot: resolved,
      });
      continue;
    }

    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const folders = buildFolderList(item.folders);
    if (folders.length === 0) continue;

    let id = typeof item.id === "string" && item.id.trim()
      ? item.id.trim()
      : legacyWorkspaceId(folders[0].path);
    while (seenIds.has(id)) {
      id = `ws-${randomUUID().slice(0, 12)}`;
    }
    seenIds.add(id);

    const legacyRoot = typeof item.legacyRoot === "string" && item.legacyRoot.trim()
      ? normalizeFolderPath(item.legacyRoot)
      : undefined;
    const nameFromMap = typeof namesMap[id] === "string" && namesMap[id].trim()
      ? namesMap[id].trim()
      : "";
    const rawName = typeof item.name === "string" && item.name.trim() ? item.name.trim() : "";

    workspaces.push({
      id,
      name: nameFromMap || rawName || folders[0].alias,
      folders,
      ...(legacyRoot ? { legacyRoot } : {}),
    });
  }

  return workspaces;
}

function findWorkspace(registry, idOrPath) {
  if (typeof idOrPath !== "string" || !idOrPath.trim()) return undefined;
  const trimmed = idOrPath.trim();
  const byId = registry.find((ws) => ws.id === trimmed);
  if (byId) return byId;

  const targetKey = folderKey(trimmed);
  if (!targetKey) return undefined;
  return registry.find((ws) =>
    (ws.legacyRoot && folderKey(ws.legacyRoot) === targetKey)
    || (ws.folders.length === 1 && folderKey(ws.folders[0].path) === targetKey),
  );
}

function findWorkspaceByFolderPath(registry, candidatePath) {
  const targetKey = folderKey(candidatePath);
  if (!targetKey) return undefined;
  return registry.find((ws) =>
    ws.folders.some((folder) => folderKey(folder.path) === targetKey),
  );
}

function createWorkspaceEntry(registry, input) {
  const folders = buildFolderList(input?.folders ?? []);
  if (folders.length === 0) {
    throw new Error("A workspace must contain at least one valid folder.");
  }
  const existingIds = new Set(registry.map((ws) => ws.id));
  let id = typeof input?.id === "string" && input.id.trim()
    ? input.id.trim()
    : (folders.length === 1 && !existingIds.has(legacyWorkspaceId(folders[0].path))
      ? legacyWorkspaceId(folders[0].path)
      : `ws-${randomUUID().slice(0, 12)}`);
  while (existingIds.has(id)) {
    id = `ws-${randomUUID().slice(0, 12)}`;
  }
  const name = typeof input?.name === "string" && input.name.trim()
    ? input.name.trim()
    : (folders.length === 1 ? folders[0].alias : `${folders[0].alias} (+${folders.length - 1})`);
  const legacyRoot = folders.length === 1 && id === legacyWorkspaceId(folders[0].path)
    ? folders[0].path
    : undefined;
  return {
    id,
    name,
    folders,
    ...(legacyRoot ? { legacyRoot } : {}),
  };
}

function addFolderToWorkspace(registry, workspaceId, folderInput) {
  const target = findWorkspace(registry, workspaceId);
  if (!target) throw new Error("Workspace not found.");
  const rawPath = typeof folderInput === "string" ? folderInput : folderInput?.path;
  const resolved = normalizeFolderPath(rawPath);
  if (!resolved) throw new Error("Folder path must be non-empty.");
  const key = folderKey(resolved);
  if (target.folders.some((folder) => folderKey(folder.path) === key)) {
    throw new Error("This folder is already part of the workspace.");
  }
  const nextFolders = buildFolderList([
    ...target.folders,
    typeof folderInput === "string" ? { path: resolved } : { ...folderInput, path: resolved },
  ]);
  const updated = { ...target, folders: nextFolders };
  return {
    workspace: updated,
    registry: registry.map((ws) => (ws.id === target.id ? updated : ws)),
  };
}

function removeFolderFromWorkspace(registry, workspaceId, folderIdOrPath) {
  const target = findWorkspace(registry, workspaceId);
  if (!target) throw new Error("Workspace not found.");
  if (target.folders.length <= 1) {
    throw new Error("A workspace must keep at least one folder.");
  }
  const matchKey = folderKey(folderIdOrPath);
  const remaining = target.folders.filter((folder) =>
    folder.id !== folderIdOrPath && folderKey(folder.path) !== matchKey,
  );
  if (remaining.length === target.folders.length) {
    throw new Error("Folder not found in this workspace.");
  }
  const updated = { ...target, folders: buildFolderList(remaining) };
  return {
    workspace: updated,
    registry: registry.map((ws) => (ws.id === target.id ? updated : ws)),
  };
}

function renameWorkspaceEntry(registry, workspaceId, nextName) {
  const target = findWorkspace(registry, workspaceId);
  if (!target) throw new Error("Only a registered workspace can be renamed.");
  const trimmed = typeof nextName === "string" ? nextName.trim() : "";
  if (!trimmed || trimmed.length > 100) {
    throw new Error("Workspace display name must contain 1 to 100 characters.");
  }
  const updated = { ...target, name: trimmed };
  return {
    workspace: updated,
    registry: registry.map((ws) => (ws.id === target.id ? updated : ws)),
  };
}

function workspaceContainsPath(workspace, candidatePath) {
  const resolved = normalizeFolderPath(candidatePath);
  if (!resolved || !workspace) return false;
  return workspace.folders.some((folder) => {
    const rel = path.relative(folder.path, resolved);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
}

module.exports = {
  addFolderToWorkspace,
  buildFolderList,
  createWorkspaceEntry,
  findWorkspace,
  findWorkspaceByFolderPath,
  folderId,
  folderKey,
  legacyWorkspaceId,
  normalizeFolderPath,
  normalizeWorkspaceRegistry,
  removeFolderFromWorkspace,
  renameWorkspaceEntry,
  workspaceContainsPath,
};
