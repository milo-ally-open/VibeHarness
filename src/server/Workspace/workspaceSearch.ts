import { readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { WorkspaceFolderEntry } from "@vibeharness/agent";

export interface WorkspaceSearchEntry {
  readonly name: string;
  readonly path: string;
  readonly type: "file" | "directory";
  readonly folderId: string;
  readonly alias: string;
  readonly displayPath: string;
}

const MAX_INDEX_ENTRIES = 250_000;
const MAX_RESULTS = 100;
const MAX_OVERFLOW_QUERY_CACHE = 32;
const OVERFLOW_QUERY_CACHE_MS = 1_000;
const INTERNAL_NAMES = new Set([".git", ".hg", ".svn", ".vibeharness", ".vibeharness-cache"]);
type SearchIndex = {
  entries: IndexedEntry[];
  overflowQueryResults: Map<string, { entries: readonly WorkspaceSearchEntry[]; expires: number }>;
  overflowQueries: Map<string, Promise<readonly WorkspaceSearchEntry[]>>;
  ready: Promise<void>;
  finished: boolean;
  overflow: boolean;
  expires: number;
};
type IndexedEntry = WorkspaceSearchEntry & { searchName: string; searchPath: string };
const indexes = new Map<string, SearchIndex>();

/** Search a short-lived workspace index, including directories and nested files. */
export async function searchWorkspacePaths(
  folders: readonly WorkspaceFolderEntry[],
  query: string,
  indexLimit = MAX_INDEX_ENTRIES,
): Promise<readonly WorkspaceSearchEntry[]> {
  const index = getWorkspaceIndex(folders, indexLimit);
  await index.ready;
  return rankWorkspacePaths(folders, index, query);
}

/** Return partial results immediately while the complete index is being built. */
export async function searchWorkspaceSnapshot(folders: readonly WorkspaceFolderEntry[], query: string) {
  const index = getWorkspaceIndex(folders, MAX_INDEX_ENTRIES);
  const indexing = !index.finished;
  return { entries: await rankWorkspacePaths(folders, index, query), indexing };
}

function getWorkspaceIndex(folders: readonly WorkspaceFolderEntry[], indexLimit: number): SearchIndex {
  const key = JSON.stringify([indexLimit, folders.map(({ id, path, alias }) => [id, path, alias])]);
  let index = indexes.get(key);
  if (!index || index.expires < Date.now()) {
    if (indexes.size >= 3) indexes.delete(indexes.keys().next().value!);
    const entries: IndexedEntry[] = [];
    index = {
      entries,
      overflowQueryResults: new Map(),
      overflowQueries: new Map(),
      ready: Promise.resolve(),
      finished: false,
      overflow: false,
      expires: Number.POSITIVE_INFINITY,
    };
    indexes.set(key, index);
    const current = index;
    current.ready = scanWorkspacePaths(folders, (entry) => entries.push({ ...entry,
      searchName: normalizeSearch(entry.name), searchPath: normalizeSearch(entry.displayPath),
    }), indexLimit).then((complete) => {
      current.overflow = !complete;
      current.finished = true;
      current.expires = Date.now() + 15_000;
    }).catch((error) => {
      if (indexes.get(key) === current) indexes.delete(key);
      throw error;
    });
    // Requests may use a partial index without awaiting the background scan.
    void current.ready.catch(() => undefined);
  }
  return index;
}

async function rankWorkspacePaths(
  folders: readonly WorkspaceFolderEntry[], index: SearchIndex, query: string,
): Promise<readonly WorkspaceSearchEntry[]> {
  const needle = normalizeSearch(query.trim()).replace(/\\/g, "/");
  const matches: Array<{ entry: WorkspaceSearchEntry; score: number }> = [];
  const consider = (entry: WorkspaceSearchEntry) => {
    const score = pathScore(entry, needle);
    if (score === undefined) return;
    matches.push({ entry, score });
    if (matches.length >= MAX_RESULTS * 2) {
      matches.sort(compareMatches);
      matches.length = MAX_RESULTS;
    }
  };
  const toResults = () => matches.sort(compareMatches).slice(0, MAX_RESULTS).map(({ entry }) => ({
    name: entry.name, path: entry.path, type: entry.type, folderId: entry.folderId,
    alias: entry.alias, displayPath: entry.displayPath,
  }));
  if (!index.overflow || !needle) {
    index.entries.forEach(consider);
    return toResults();
  }

  const cached = index.overflowQueryResults.get(needle);
  if (cached && cached.expires > Date.now()) {
    index.overflowQueryResults.delete(needle);
    index.overflowQueryResults.set(needle, cached);
    return cached.entries;
  }
  if (cached) index.overflowQueryResults.delete(needle);

  let pending = index.overflowQueries.get(needle);
  if (!pending) {
    pending = scanWorkspacePaths(folders, consider).then(() => {
      const results = toResults();
      index.overflowQueryResults.set(needle, {
        entries: results,
        expires: Date.now() + OVERFLOW_QUERY_CACHE_MS,
      });
      while (index.overflowQueryResults.size > MAX_OVERFLOW_QUERY_CACHE) {
        index.overflowQueryResults.delete(index.overflowQueryResults.keys().next().value!);
      }
      return results;
    });
    index.overflowQueries.set(needle, pending);
  }
  try {
    return await pending;
  } finally {
    if (index.overflowQueries.get(needle) === pending) index.overflowQueries.delete(needle);
  }
}

function compareMatches(a: { entry: WorkspaceSearchEntry; score: number }, b: { entry: WorkspaceSearchEntry; score: number }) {
  return b.score - a.score || a.entry.displayPath.localeCompare(b.entry.displayPath);
}

function pathScore(entry: WorkspaceSearchEntry, query: string): number | undefined {
  if (!query) return entry.type === "file" ? 1 : 0;
  const indexed = entry as Partial<IndexedEntry>;
  const name = indexed.searchName ?? normalizeSearch(entry.name);
  const path = indexed.searchPath ?? normalizeSearch(entry.displayPath);
  if (name === query) return 10_000;
  if (name.startsWith(query)) return 9_000 - name.length;
  if (name.includes(query)) return 8_000 - name.length;
  if (path.includes(query)) return 7_000 - path.length;
  let cursor = 0;
  let gaps = 0;
  for (const char of query) {
    const next = path.indexOf(char, cursor);
    if (next < 0) return undefined;
    gaps += next - cursor;
    cursor = next + 1;
  }
  return 5_000 - Math.min(gaps, 2_000) - path.length;
}

function normalizeSearch(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

/** Keep the cached index bounded while allowing searches beyond its limit. */
async function scanWorkspacePaths(
  folders: readonly WorkspaceFolderEntry[], visit: (entry: WorkspaceSearchEntry) => void, limit = Infinity,
): Promise<boolean> {
  const roots = await Promise.all(folders.map(async (folder) => ({ folder, root: await realpath(folder.path).catch(() => undefined) })));
  const queue = roots.flatMap(({ folder, root }) => root ? [{ folder, root, path: "", canonical: root }] : []);
  const visited = new Set<string>();
  let cursor = 0;
  let count = 0;
  while (cursor < queue.length) {
    const batch = queue.slice(cursor, cursor + 8);
    cursor += batch.length;
    const listings = await Promise.all(batch.map(async (directory) => {
      const key = `${directory.folder.id}\0${process.platform === "win32" ? directory.canonical.toLowerCase() : directory.canonical}`;
      if (visited.has(key)) return undefined;
      visited.add(key);
      const entries = await readdir(directory.canonical, { withFileTypes: true }).catch(() => []);
      return { directory, entries };
    }));
    for (const listing of listings) {
      if (!listing) continue;
      const { folder, root, path, canonical } = listing.directory;
      for (const entry of listing.entries) {
        if (INTERNAL_NAMES.has(entry.name.toLowerCase())) continue;
        const childPath = path ? `${path}/${entry.name}` : entry.name;
        let childCanonical = join(canonical, entry.name);
        let type: "file" | "directory";
        if (entry.isDirectory()) type = "directory";
        else if (entry.isFile()) type = "file";
        else if (entry.isSymbolicLink()) {
          const actual = await realpath(childCanonical).catch(() => undefined);
          if (!actual) continue;
          const rel = relative(root, actual);
          if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)
            || rel.split(sep).some((part) => INTERNAL_NAMES.has(part.toLowerCase()))) continue;
          const info = await stat(actual).catch(() => undefined);
          if (!info?.isFile() && !info?.isDirectory()) continue;
          childCanonical = actual;
          type = info.isDirectory() ? "directory" : "file";
        } else continue;
        if (count++ >= limit) return false;
        visit({ name: entry.name, path: childPath, type, folderId: folder.id, alias: folder.alias,
          displayPath: folders.length > 1 ? `${folder.alias}/${childPath}` : childPath });
        if (type === "directory") queue.push({ folder, root, path: childPath, canonical: childCanonical });
      }
    }
  }
  return true;
}
