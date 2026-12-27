import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { createServiceToken, definePlugin, type ServiceToken } from "@vibeharness/sdk";
import { z } from "zod";
import { currentWorkspaceFolderId } from "./workspaceFolderScope.js";
import {
  resolveWorkspacePath,
  sameWorkspacePath,
  type ResolvedWorkspacePath,
} from "../Files/workspacePath.js";

export interface WorkspaceFolderEntry {
  readonly id: string;
  readonly alias: string;
  readonly path: string;
}

export interface WorkspaceFolderInput {
  readonly id?: string | undefined;
  readonly alias?: string | undefined;
  readonly path: string;
}

export interface WorkspaceFolderRegistry {
  list(): readonly WorkspaceFolderEntry[];
  setFolders(folders: readonly WorkspaceFolderInput[]): readonly WorkspaceFolderEntry[];
  getByKey(folderKey: string): WorkspaceFolderEntry | undefined;
  onDidChange(listener: (folders: readonly WorkspaceFolderEntry[]) => void): () => void;
}

export const WorkspaceFolderRegistryToken: ServiceToken<WorkspaceFolderRegistry> = createServiceToken(
  "vibeharness.agent.workspace-folder-registry",
);

export interface SessionAccessPolicy {
  isFullAccess(sessionId: string): boolean | Promise<boolean>;
}

export const SessionAccessPolicyToken: ServiceToken<SessionAccessPolicy> = createServiceToken(
  "vibeharness.agent.session-access-policy",
);

export async function sessionHasFullAccess(
  context: {
    has(token: ServiceToken<SessionAccessPolicy>): boolean;
    get(token: ServiceToken<SessionAccessPolicy>): SessionAccessPolicy;
  },
  sessionId: string,
): Promise<boolean> {
  if (!context.has(SessionAccessPolicyToken)) return false;
  return Boolean(await context.get(SessionAccessPolicyToken).isFullAccess(sessionId));
}

function folderIdentity(folderPath: string): string {
  const resolved = resolve(folderPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function workspaceFolderId(folderPath: string): string {
  return createHash("sha256").update(folderIdentity(folderPath)).digest("hex").slice(0, 12);
}

function defaultAliasForPath(folderPath: string): string {
  const resolved = resolve(folderPath);
  const name = basename(resolved).replace(/[\\/]/g, "").trim();
  return name || resolved.replace(/[:\\/]+/g, "") || "folder";
}

export function buildWorkspaceFolderEntries(
  inputs: readonly (string | WorkspaceFolderInput)[],
): WorkspaceFolderEntry[] {
  const seen = new Set<string>();
  const usedAliases = new Set<string>();
  const result: WorkspaceFolderEntry[] = [];

  for (const item of inputs) {
    const rawPath = typeof item === "string" ? item : item.path;
    if (!rawPath?.trim()) continue;
    const resolvedPath = resolve(rawPath.trim());
    const identity = folderIdentity(resolvedPath);
    if (seen.has(identity)) continue;
    seen.add(identity);

    const requestedAlias = typeof item === "object" && item.alias
      ? item.alias.replace(/[\\/]/g, "").trim()
      : "";
    const baseAlias = requestedAlias || defaultAliasForPath(resolvedPath);
    let alias = baseAlias;
    let suffix = 2;
    while (usedAliases.has(alias.toLowerCase())) {
      alias = `${baseAlias}-${suffix}`;
      suffix += 1;
    }
    usedAliases.add(alias.toLowerCase());

    const explicitId = typeof item === "object" && item.id?.trim() ? item.id.trim() : undefined;
    result.push({
      id: explicitId ?? workspaceFolderId(resolvedPath),
      alias,
      path: resolvedPath,
    });
  }

  return result;
}

export function parseWorkspaceFoldersEnv(
  raw: string | undefined,
  fallbackWorkspaceRoot: string,
): WorkspaceFolderEntry[] {
  if (raw?.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const entries = buildWorkspaceFolderEntries(
          parsed.filter((item): item is string | WorkspaceFolderInput =>
            typeof item === "string"
            || (typeof item === "object" && item !== null && typeof (item as { path?: unknown }).path === "string"),
          ),
        );
        if (entries.length > 0) return entries;
      }
    } catch {
      // Fall back to the single workspace root when env JSON is malformed.
    }
  }
  return buildWorkspaceFolderEntries([fallbackWorkspaceRoot]);
}

export function findWorkspaceFolder(
  folders: readonly WorkspaceFolderEntry[],
  folderKey: string,
): WorkspaceFolderEntry | undefined {
  const trimmed = folderKey.trim();
  if (!trimmed) return undefined;
  const byId = folders.find((folder) => folder.id === trimmed);
  if (byId) return byId;
  const byAlias = folders.find((folder) => folder.alias.toLowerCase() === trimmed.toLowerCase());
  if (byAlias) return byAlias;
  const resolved = resolve(trimmed);
  return folders.find((folder) => sameWorkspacePath(folder.path, resolved));
}

export function resolvePluginWorkspaceFolders(
  context: {
    has(token: ServiceToken<WorkspaceFolderRegistry>): boolean;
    get(token: ServiceToken<WorkspaceFolderRegistry>): WorkspaceFolderRegistry;
  },
  fallbackWorkspaceRoot: string,
): readonly WorkspaceFolderEntry[] {
  if (context.has(WorkspaceFolderRegistryToken)) {
    const listed = context.get(WorkspaceFolderRegistryToken).list();
    if (listed.length > 0) return listed;
  }
  return buildWorkspaceFolderEntries([fallbackWorkspaceRoot]);
}

export function createWorkspaceFolderRegistry(
  initialFolders: readonly (string | WorkspaceFolderInput)[],
): WorkspaceFolderRegistry {
  let folders = buildWorkspaceFolderEntries(initialFolders);
  const listeners = new Set<(folders: readonly WorkspaceFolderEntry[]) => void>();

  return {
    list() {
      const selected = folders.find((folder) => folder.id === currentWorkspaceFolderId());
      return selected ? [selected, ...folders.filter((folder) => folder.id !== selected.id)] : folders;
    },
    setFolders(next) {
      folders = buildWorkspaceFolderEntries(next);
      for (const listener of listeners) listener(folders);
      return folders;
    },
    getByKey(folderKey) {
      return findWorkspaceFolder(folders, folderKey);
    },
    onDidChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  folders: z.array(z.object({
    id: z.string().min(1).optional(),
    alias: z.string().min(1).optional(),
    path: z.string().min(1),
  })).optional(),
});

export const workspaceFolderRegistry = definePlugin({
  name: "@vibeharness/agent.workspace-folder-registry",
  version: "0.1.0",
  configSchema,
  provides: [WorkspaceFolderRegistryToken],
}, (context) => {
  const initial = context.config.folders && context.config.folders.length > 0
    ? buildWorkspaceFolderEntries(context.config.folders)
    : parseWorkspaceFoldersEnv(
        process.env.VIBEHARNESS_WORKSPACE_FOLDERS,
        context.config.workspaceRoot,
      );
  const registry = createWorkspaceFolderRegistry(initial);
  context.provide(WorkspaceFolderRegistryToken, registry);
  return () => undefined;
});

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

export interface ResolvedFolderTarget extends ResolvedWorkspacePath {
  readonly folder: WorkspaceFolderEntry;
  readonly canonicalFolderRoot: string;
  readonly relativePath: string;
  readonly displayPath: string;
  readonly outsideWorkspace?: boolean;
}

function splitAliasPrefix(
  folders: readonly WorkspaceFolderEntry[],
  requestedPath: string,
): { readonly folder: WorkspaceFolderEntry; readonly rest: string } | undefined {
  const normalized = requestedPath.replace(/\\/g, "/");
  const trimmedTrailing = normalized.replace(/\/+$/, "");
  for (const folder of folders) {
    if (normalized === folder.alias || trimmedTrailing === folder.alias) {
      return { folder, rest: "." };
    }
    const prefix = `${folder.alias}/`;
    if (normalized.startsWith(prefix)) {
      return { folder, rest: normalized.slice(prefix.length) || "." };
    }
  }
  if (process.platform === "win32") {
    const lowerTrimmed = trimmedTrailing.toLowerCase();
    const lowerNormalized = normalized.toLowerCase();
    for (const folder of folders) {
      const lowerAlias = folder.alias.toLowerCase();
      if (lowerTrimmed === lowerAlias) {
        return { folder, rest: "." };
      }
      const lowerPrefix = `${lowerAlias}/`;
      if (lowerNormalized.startsWith(lowerPrefix)) {
        return { folder, rest: normalized.slice(lowerPrefix.length) || "." };
      }
    }
  }
  return undefined;
}

async function resolveInsideFolder(
  folder: WorkspaceFolderEntry,
  protectedRoot: string,
  requestedPath: string,
  foldersCount: number,
  options: { readonly allowMissing?: boolean; readonly allowDirectory?: boolean; readonly followSymlinks?: boolean },
): Promise<ResolvedFolderTarget> {
  const canonicalFolderRoot = await realpath(folder.path);
  const canonicalProtected = await realpath(protectedRoot).catch(() => resolve(protectedRoot));
  let relativeCandidate = requestedPath;
  if (isAbsolute(requestedPath)) {
    const absoluteTarget = resolve(requestedPath);
    const matchedRoot = isWithin(folder.path, absoluteTarget)
      ? folder.path
      : isWithin(canonicalFolderRoot, absoluteTarget)
        ? canonicalFolderRoot
        : undefined;
    if (!matchedRoot) {
      throw new Error("Path must stay inside the task workspace.");
    }
    relativeCandidate = relative(matchedRoot, absoluteTarget) || ".";
  }
  let resolved: ResolvedWorkspacePath;
  try {
    resolved = await resolveWorkspacePath(
      canonicalFolderRoot,
      canonicalProtected,
      relativeCandidate,
      ...(options.allowMissing ? [{ allowMissing: true }] : []),
    );
  } catch (error) {
    const isMissing = error instanceof Error && "code" in error && error.code === "ENOENT";
    const normalizedRel = relativeCandidate.replace(/\\/g, "/");
    const aliasPrefix = `${folder.alias}/`;
    const stripped = normalizedRel === folder.alias
      ? "."
      : normalizedRel.startsWith(aliasPrefix)
        ? (normalizedRel.slice(aliasPrefix.length) || ".")
        : undefined;
    if (isMissing && stripped && !options.allowMissing) {
      resolved = await resolveWorkspacePath(
        canonicalFolderRoot,
        canonicalProtected,
        stripped,
      );
    } else {
      throw error;
    }
  }
  let targetPath = resolved.path;
  if (options.followSymlinks && resolved.symbolicLink) {
    const actual = await realpath(resolved.path);
    if (!isWithin(canonicalFolderRoot, actual)) {
      throw new Error("Resolved path escapes the task workspace.");
    }
    if (isWithin(canonicalProtected, actual)) {
      throw new Error("Agent implementation files are protected.");
    }
    targetPath = actual;
  }
  const rel = relative(canonicalFolderRoot, targetPath).split(sep).join("/");
  return {
    ...resolved,
    path: targetPath,
    folder,
    canonicalFolderRoot,
    relativePath: rel,
    displayPath: foldersCount > 1 ? (rel ? `${folder.alias}/${rel}` : folder.alias) : rel,
  };
}

async function resolveHostPathTarget(
  primaryFolder: WorkspaceFolderEntry,
  protectedRoot: string,
  candidatePath: string,
  options: { readonly allowMissing?: boolean; readonly followSymlinks?: boolean },
): Promise<ResolvedFolderTarget> {
  const canonicalProtected = await realpath(protectedRoot).catch(() => resolve(protectedRoot));
  const lexicalTarget = resolve(candidatePath);
  const info = await lstat(lexicalTarget).catch((error: unknown) => {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
    if (!missing || options.allowMissing !== true) throw error;
    return undefined;
  });

  let ancestor = info ? dirname(lexicalTarget) : lexicalTarget;
  while (true) {
    try {
      const actualAncestor = await realpath(ancestor);
      const actualPath = resolve(actualAncestor, relative(ancestor, lexicalTarget));
      const symbolicLink = info?.isSymbolicLink() ?? false;
      let targetPath = info && !symbolicLink
        ? await realpath(lexicalTarget)
        : actualPath;
      if (options.followSymlinks && symbolicLink) {
        targetPath = await realpath(lexicalTarget);
      }
      if (isWithin(canonicalProtected, targetPath)) {
        throw new Error("Agent implementation files are protected.");
      }
      return {
        path: targetPath,
        ...(info === undefined ? {} : { info }),
        symbolicLink,
        folder: primaryFolder,
        canonicalFolderRoot: dirname(targetPath),
        relativePath: basename(targetPath),
        displayPath: targetPath,
        outsideWorkspace: true,
      };
    } catch (error) {
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      if (!missing || !options.allowMissing) throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw error;
      ancestor = parent;
    }
  }
}

export async function resolveFolderPathTarget(
  folders: readonly WorkspaceFolderEntry[],
  protectedRoot: string,
  requestedPath: string,
  options: {
    readonly folder?: string;
    readonly allowMissing?: boolean;
    readonly allowDirectory?: boolean;
    readonly followSymlinks?: boolean;
    readonly allowOutsideWorkspace?: boolean;
  } = {},
): Promise<ResolvedFolderTarget> {
  if (folders.length === 0) {
    throw new Error("The workspace has no configured folders.");
  }
  const trimmed = requestedPath.trim();
  if (!trimmed) {
    throw new Error("Path must be non-empty.");
  }

  if (options.folder?.trim()) {
    const explicit = findWorkspaceFolder(folders, options.folder);
    if (!explicit) {
      if (options.allowOutsideWorkspace && isAbsolute(options.folder.trim())) {
        const externalRoot = resolve(options.folder.trim());
        const candidatePath = isAbsolute(trimmed) ? resolve(trimmed) : resolve(externalRoot, trimmed);
        return resolveHostPathTarget(
          { id: "host", alias: externalRoot, path: externalRoot },
          protectedRoot,
          candidatePath,
          options,
        );
      }
      throw new Error(
        `Unknown workspace folder '${options.folder}'. Available folders: ${folders.map((f) => f.alias).join(", ")}.`,
      );
    }
    if (options.allowOutsideWorkspace) {
      const candidatePath = isAbsolute(trimmed) ? resolve(trimmed) : resolve(explicit.path, trimmed);
      const canonicalRoot = await realpath(explicit.path).catch(() => resolve(explicit.path));
      if (!isWithin(explicit.path, candidatePath) && !isWithin(canonicalRoot, candidatePath)) {
        return resolveHostPathTarget(explicit, protectedRoot, candidatePath, options);
      }
    }
    return resolveInsideFolder(explicit, protectedRoot, trimmed, folders.length, options);
  }

  if (isAbsolute(trimmed)) {
    const absoluteRequested = resolve(trimmed);
    for (const folder of folders) {
      const canonicalFolderRoot = await realpath(folder.path).catch(() => undefined);
      if (!canonicalFolderRoot) continue;
      if (isWithin(folder.path, absoluteRequested) || isWithin(canonicalFolderRoot, absoluteRequested)) {
        return resolveInsideFolder(folder, protectedRoot, absoluteRequested, folders.length, options);
      }
    }
    if (options.allowOutsideWorkspace) {
      return resolveHostPathTarget(folders[0]!, protectedRoot, absoluteRequested, options);
    }
    throw new Error("Path must be workspace-relative or stay inside the workspace folders.");
  }

  if (folders.length === 1) {
    const singleFolder = folders[0]!;
    if (options.allowOutsideWorkspace) {
      const lexical = resolve(singleFolder.path, trimmed);
      if (!isWithin(singleFolder.path, lexical)) {
        return resolveHostPathTarget(singleFolder, protectedRoot, lexical, options);
      }
    }
    return resolveInsideFolder(singleFolder, protectedRoot, trimmed, 1, options);
  }

  const prefixed = splitAliasPrefix(folders, trimmed);
  if (prefixed) {
    return resolveInsideFolder(prefixed.folder, protectedRoot, prefixed.rest, folders.length, options);
  }

  const selected = folders.find((folder) => folder.id === currentWorkspaceFolderId());
  if (selected) {
    try {
      return await resolveInsideFolder(selected, protectedRoot, trimmed, folders.length, options);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }

  if (options.allowOutsideWorkspace) {
    const primary = folders[0]!;
    const lexicalFromPrimary = resolve(primary.path, trimmed);
    if (!isWithin(primary.path, lexicalFromPrimary)) {
      return resolveHostPathTarget(primary, protectedRoot, lexicalFromPrimary, options);
    }
  }

  const canonicalProtected = await realpath(protectedRoot).catch(() => resolve(protectedRoot));
  const existingMatches: ResolvedFolderTarget[] = [];
  for (const folder of folders) {
    const canonicalFolderRoot = await realpath(folder.path).catch(() => undefined);
    if (!canonicalFolderRoot) continue;
    try {
      const resolved = await resolveWorkspacePath(canonicalFolderRoot, canonicalProtected, trimmed);
      const rel = relative(canonicalFolderRoot, resolved.path).split(sep).join("/");
      if (resolved.info && !options.allowDirectory && !resolved.info.isFile() && !resolved.info.isDirectory()) {
        continue;
      }
      existingMatches.push({
        ...resolved,
        folder,
        canonicalFolderRoot,
        relativePath: rel,
        displayPath: rel ? `${folder.alias}/${rel}` : folder.alias,
      });
    } catch {
      // Not present in this folder.
    }
  }

  if (existingMatches.length === 1) {
    const match = existingMatches[0]!;
    return match;
  }

  if (existingMatches.length > 1) {
    throw new Error(
      `Ambiguous path '${trimmed}' matches multiple workspace folders (${existingMatches.map((m) => m.folder.alias).join(", ")}). Prefix with '<alias>/${trimmed}' or pass 'folder'.`,
    );
  }

  if (options.allowMissing) {
    throw new Error(
      `Multiple folders exist in this workspace (${folders.map((f) => f.alias).join(", ")}). Prefix '${trimmed}' with '<alias>/' or pass 'folder' to specify where to create it.`,
    );
  }

  const missing = new Error(`Path '${trimmed}' was not found in any workspace folder.`) as NodeJS.ErrnoException;
  missing.code = "ENOENT";
  throw missing;
}

export async function resolveFolderDirectoryScopes(
  folders: readonly WorkspaceFolderEntry[],
  protectedRoot: string,
  requestedDir?: string,
  requestedFolder?: string,
  options: { readonly allowOutsideWorkspace?: boolean; readonly allowFile?: boolean } = {},
): Promise<Array<{
  readonly folder: WorkspaceFolderEntry;
  readonly dirPath: string;
  readonly relativeDir: string;
  readonly outsideWorkspace?: boolean;
}>> {
  if (folders.length === 0) throw new Error("The workspace has no configured folders.");
  const trimmed = requestedDir?.trim() ?? "";

  if (requestedFolder?.trim()) {
    const explicit = findWorkspaceFolder(folders, requestedFolder);
    if (!explicit) {
      if (options.allowOutsideWorkspace && isAbsolute(requestedFolder.trim())) {
        const externalRoot = resolve(requestedFolder.trim());
        const candidatePath = !trimmed || trimmed === "."
          ? externalRoot
          : isAbsolute(trimmed)
            ? resolve(trimmed)
            : resolve(externalRoot, trimmed);
        const target = await resolveHostPathTarget(
          { id: "host", alias: externalRoot, path: externalRoot },
          protectedRoot,
          candidatePath,
          { followSymlinks: true },
        );
        const info = await lstat(target.path);
        if (!info.isDirectory() && !(options.allowFile && info.isFile())) {
          throw new Error(options.allowFile ? "Search path must be a file or directory." : "Search root must be a directory.");
        }
        return [{
          folder: { id: "host", alias: target.path, path: target.path },
          dirPath: target.path,
          relativeDir: "",
          outsideWorkspace: true,
        }];
      }
      throw new Error(
        `Unknown workspace folder '${requestedFolder}'. Available folders: ${folders.map((f) => f.alias).join(", ")}.`,
      );
    }
    const target = await resolveInsideFolder(explicit, protectedRoot, trimmed || ".", folders.length, {
      allowDirectory: true,
      followSymlinks: true,
    });
    const info = await lstat(target.path);
    if (!info.isDirectory() && !(options.allowFile && info.isFile())) {
      throw new Error(options.allowFile ? "Search path must be a file or directory." : "Search root must be a directory.");
    }
    return [{ folder: explicit, dirPath: target.path, relativeDir: target.relativePath }];
  }

  if (!trimmed || trimmed === ".") {
    const scopes: Array<{
      readonly folder: WorkspaceFolderEntry;
      readonly dirPath: string;
      readonly relativeDir: string;
      readonly outsideWorkspace?: boolean;
    }> = [];
    for (const folder of folders) {
      const canonical = await realpath(folder.path).catch(() => undefined);
      if (!canonical) continue;
      scopes.push({ folder, dirPath: canonical, relativeDir: "" });
    }
    return scopes;
  }

  if (isAbsolute(trimmed)) {
    const target = await resolveFolderPathTarget(folders, protectedRoot, trimmed, {
      allowDirectory: true,
      ...(options.allowOutsideWorkspace !== undefined
        ? { allowOutsideWorkspace: options.allowOutsideWorkspace }
        : {}),
    });
    const info = await lstat(target.path);
    if (!info.isDirectory() && !(options.allowFile && info.isFile())) {
      throw new Error(options.allowFile ? "Search path must be a file or directory." : "Search root must be a directory.");
    }
    if (target.outsideWorkspace) {
      return [{
        folder: { ...target.folder, path: target.path },
        dirPath: target.path,
        relativeDir: "",
        outsideWorkspace: true,
      }];
    }
    return [{ folder: target.folder, dirPath: target.path, relativeDir: target.relativePath }];
  }

  if (folders.length === 1) {
    const folder = folders[0]!;
    const canonicalRoot = await realpath(folder.path);
    if (!isWithin(canonicalRoot, resolve(canonicalRoot, trimmed))) {
      if (options.allowOutsideWorkspace) {
        const target = await resolveHostPathTarget(folder, protectedRoot, resolve(folder.path, trimmed), {
          followSymlinks: true,
        });
        const info = await lstat(target.path);
        if (!info.isDirectory() && !(options.allowFile && info.isFile())) {
          throw new Error(options.allowFile ? "Search path must be a file or directory." : "Search root must be a directory.");
        }
        return [{
          folder: { ...folder, path: target.path },
          dirPath: target.path,
          relativeDir: "",
          outsideWorkspace: true,
        }];
      }
      throw new Error("Search path must stay inside the task workspace (path escapes root).");
    }
    const target = await resolveInsideFolder(folder, protectedRoot, trimmed, 1, {
      allowDirectory: true,
      followSymlinks: true,
    });
    const info = await lstat(target.path);
    if (!info.isDirectory() && !(options.allowFile && info.isFile())) {
      throw new Error(options.allowFile ? "Search path must be a file or directory." : "Search root must be a directory.");
    }
    return [{ folder, dirPath: target.path, relativeDir: target.relativePath }];
  }

  const prefixed = splitAliasPrefix(folders, trimmed);
  if (prefixed) {
    const canonicalRoot = await realpath(prefixed.folder.path);
    if (!isWithin(canonicalRoot, resolve(canonicalRoot, prefixed.rest))) {
      throw new Error("Search path must stay inside the task workspace (path escapes root).");
    }
    const target = await resolveInsideFolder(prefixed.folder, protectedRoot, prefixed.rest, folders.length, {
      allowDirectory: true,
      followSymlinks: true,
    });
    const info = await lstat(target.path);
    if (!info.isDirectory() && !(options.allowFile && info.isFile())) {
      throw new Error(options.allowFile ? "Search path must be a file or directory." : "Search root must be a directory.");
    }
    return [{ folder: prefixed.folder, dirPath: target.path, relativeDir: target.relativePath }];
  }

  if (options.allowOutsideWorkspace) {
    const primary = folders[0]!;
    const canonicalPrimary = await realpath(primary.path);
    const escapingTarget = resolve(primary.path, trimmed);
    if (!isWithin(primary.path, escapingTarget) && !isWithin(canonicalPrimary, escapingTarget)) {
      const target = await resolveHostPathTarget(primary, protectedRoot, escapingTarget, {
        followSymlinks: true,
      });
      const info = await lstat(target.path);
      if (!info.isDirectory() && !(options.allowFile && info.isFile())) {
        throw new Error(options.allowFile ? "Search path must be a file or directory." : "Search root must be a directory.");
      }
      return [{
        folder: { ...primary, path: target.path },
        dirPath: target.path,
        relativeDir: "",
        outsideWorkspace: true,
      }];
    }
  }

  const canonicalProtected = await realpath(protectedRoot).catch(() => resolve(protectedRoot));
  const matches: Array<{ readonly folder: WorkspaceFolderEntry; readonly dirPath: string; readonly relativeDir: string }> = [];
  for (const folder of folders) {
    const canonicalRoot = await realpath(folder.path).catch(() => undefined);
    if (!canonicalRoot) continue;
    try {
      const resolved = await resolveWorkspacePath(canonicalRoot, canonicalProtected, trimmed);
      if (resolved.info?.isDirectory() || (options.allowFile && resolved.info?.isFile())) {
        matches.push({
          folder,
          dirPath: resolved.path,
          relativeDir: relative(canonicalRoot, resolved.path).split(sep).join("/"),
        });
      }
    } catch {
      // Directory not present in this folder.
    }
  }
  if (matches.length === 0) {
    throw new Error(`Directory '${trimmed}' was not found in any workspace folder.`);
  }
  return matches;
}
