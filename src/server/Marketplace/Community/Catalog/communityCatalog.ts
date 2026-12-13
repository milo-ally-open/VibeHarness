import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, posix } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readMcpConfigFile, removeMcpServerConfig, saveMcpServerConfig } from "@vibeharness/agent";
import type { MarketType } from "../../marketplaceStore.js";
import { MarketplaceStoreError } from "../../marketplaceStore.js";

const DEFAULT_REPOSITORY = { owner: "MuLiuSaMa", name: "MeowCode-Plugins" };
const CACHE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TREE_BYTES = 8 * 1024 * 1024;
const MAX_ITEMS = 1_000;
const MAX_ITEM_FILES = 500;
const MAX_ITEM_BYTES = 16 * 1024 * 1024;
const MAX_CONCURRENT = 12;
const MAX_RETRIES = 3;
const idSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/i).refine((id) => !id.includes(".."));
const shaSchema = z.string().regex(/^[a-f0-9]{7,64}$/i);
const typeByDirectory: Record<string, MarketType> = {
  skills: "skill",
  plugins: "plugin",
  mcp: "mcp",
};
const directoryByType: Record<MarketType, string> = {
  skill: "skills",
  plugin: "plugins",
  mcp: "mcp",
};
const mimeByExtension: Record<string, string> = {
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

export type CommunityMarketEntry = {
  readonly id: string;
  readonly type: MarketType;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly source: "community";
  readonly tags: readonly string[];
  readonly version: string;
  readonly entry: string;
  readonly entryKind: "dir" | "file";
  readonly icon?: string;
  readonly author?: string;
  readonly homepage?: string;
  readonly requiresEnv?: readonly string[];
  readonly installed: boolean;
  readonly managed: boolean;
  readonly installable: boolean;
  readonly envReady?: boolean;
};

type Blob = { readonly path: string; readonly sha: string };
type CatalogItem = {
  readonly item: Omit<CommunityMarketEntry, "installed" | "managed" | "installable" | "envReady">;
  readonly blobs: readonly Blob[];
  readonly mcpServer?: Record<string, unknown>;
};
type CacheFile = { readonly cachedAt: string; readonly items: readonly CatalogItem[] };
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
const cachedItemSchema = z.object({
  item: z.object({
    id: idSchema,
    type: z.enum(["plugin", "skill", "mcp"]),
    name: z.string(),
    description: z.string(),
    category: z.string(),
    source: z.literal("community"),
    tags: z.array(z.string()),
    version: z.string(),
    entry: z.string(),
    entryKind: z.enum(["dir", "file"]),
    icon: z.string().optional(),
    author: z.string().optional(),
    homepage: z.string().optional(),
    requiresEnv: z.array(z.string()).optional(),
  }),
  blobs: z.array(z.object({
    path: z.string().refine((value) => !value.startsWith("/") && !value.split("/").includes("..")),
    sha: shaSchema,
  })),
  mcpServer: z.record(z.string(), z.unknown()).optional(),
});

export function createCommunityCatalog(options: {
  readonly fetch?: FetchLike;
  readonly repository?: { readonly owner: string; readonly name: string };
  readonly wait?: (milliseconds: number) => Promise<void>;
} = {}) {
  const fetchImpl = options.fetch ?? fetch;
  const repository = options.repository ?? DEFAULT_REPOSITORY;
  const wait = options.wait ?? ((milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const treeUrl = new URL(
    `/api/v5/repos/${repository.owner}/${repository.name}/git/trees/main?recursive=1`,
    "https://api.gitcode.com",
  ).toString();
  const rawBlobRoot = `https://raw.gitcode.com/${repository.owner}/${repository.name}/blobs/`;
  const rawUrl = (sha: string, filename: string) => new URL(
    `${encodeURIComponent(sha)}/${encodeURIComponent(filename)}`,
    rawBlobRoot,
  ).toString();
  let memoryCache: { readonly items: readonly CatalogItem[]; readonly cachedAt: number } | undefined;
  const iconCache = new Map<string, string>();

  return {
    async list(input: {
      readonly homeDirectory: string;
      readonly skillsDirectory: string;
      readonly markerDirectory: string;
      readonly refresh?: boolean;
      readonly officialIds?: ReadonlySet<string>;
    }) {
      const items = await loadItems(input.homeDirectory, Boolean(input.refresh));
      const visible = items.filter((entry) => !input.officialIds?.has(`${entry.item.type}:${entry.item.id}`));
      const entries = await Promise.all(visible.map(async (entry) => {
        const installed = await isInstalled(entry, input);
        return {
          ...entry.item,
          installed,
          managed: installed && await isManaged(entry.item.type, entry.item.id, input.markerDirectory),
          installable: entry.item.type !== "plugin",
          ...(entry.item.type === "mcp" && entry.item.requiresEnv
            ? { envReady: entry.item.requiresEnv.every((name) => Boolean(process.env[name])) }
            : {}),
        };
      }));
      const iconItems = visible.filter(({ item }) => item.icon);
      const iconResults = await mapLimited(iconItems, MAX_CONCURRENT, async (entry) => [
        `${entry.item.type}:${entry.item.id}`,
        await iconDataUrl(entry),
      ] as const);
      const icons = Object.fromEntries(iconResults);
      return { entries, icons: Object.fromEntries(Object.entries(icons).filter(([, value]) => value)) };
    },

    async detail(input: { readonly type: MarketType; readonly id: string; readonly homeDirectory: string }) {
      const id = parseId(input.id);
      const items = await loadItems(input.homeDirectory, false);
      const entry = items.find(({ item }) => item.type === input.type && item.id === id);
      if (!entry) throw new MarketplaceStoreError(`Community item '${input.type}/${id}' was not found.`, 404);
      if (input.type !== "skill") return { item: entry.item };
      const blob = entry.blobs.find(({ path }) => path === `skills/${id}/SKILL.md`);
      if (!blob) return { item: entry.item };
      try {
        const raw = await fetchText(blob.sha, "SKILL.md");
        const normalized = raw.replace(/\r\n/g, "\n");
        const frontmatterEnd = normalized.startsWith("---\n") ? normalized.indexOf("\n---", 4) : -1;
        const body = (frontmatterEnd >= 0 ? normalized.slice(frontmatterEnd + 4) : normalized).trim();
        return { item: entry.item, detail: body.length > 60_000 ? `${body.slice(0, 59_999)}…` : body };
      } catch {
        return { item: entry.item };
      }
    },

    async install(input: {
      readonly type: MarketType;
      readonly id: string;
      readonly homeDirectory: string;
      readonly skillsDirectory: string;
      readonly markerDirectory: string;
    }) {
      const id = parseId(input.id);
      const items = await loadItems(input.homeDirectory, false);
      const entry = items.find(({ item }) => item.type === input.type && item.id === id);
      if (!entry) throw new MarketplaceStoreError(`Community item '${input.type}/${id}' was not found.`, 404);
      if (input.type === "plugin") {
        throw new MarketplaceStoreError(
          "Community plugins require a VibeHarness-compatible manifest and permission review before installation.",
          422,
        );
      }
      if (input.type === "skill") return installSkill(entry, input);
      return installMcp(entry, input);
    },
  };

  async function loadItems(homeDirectory: string, refresh: boolean): Promise<readonly CatalogItem[]> {
    if (!refresh && memoryCache && Date.now() - memoryCache.cachedAt < CACHE_TTL_MS) {
      return memoryCache.items;
    }
    if (!refresh) {
      const disk = await readCache(homeDirectory);
      if (disk && Date.now() - Date.parse(disk.cachedAt) < CACHE_TTL_MS) {
        memoryCache = { items: disk.items, cachedAt: Date.now() };
        return disk.items;
      }
    }
    try {
      const items = await fetchItems();
      memoryCache = { items, cachedAt: Date.now() };
      await writeCache(homeDirectory, items);
      return items;
    } catch (error) {
      if (memoryCache) return memoryCache.items;
      const disk = await readCache(homeDirectory);
      if (disk) {
        memoryCache = { items: disk.items, cachedAt: Date.now() };
        return disk.items;
      }
      throw error;
    }
  }

  async function fetchItems(): Promise<CatalogItem[]> {
    const treeResponse = await fetchBytes(treeUrl, MAX_TREE_BYTES);
    let parsedTree: unknown;
    try {
      parsedTree = JSON.parse(new TextDecoder().decode(treeResponse));
    } catch {
      throw new MarketplaceStoreError("Community marketplace returned an invalid repository tree.", 502);
    }
    const treeSchema = z.object({
      tree: z.array(z.object({
        type: z.string().optional(),
        path: z.string().optional(),
        sha: shaSchema.optional(),
      })).optional(),
    });
    const result = treeSchema.safeParse(parsedTree);
    if (!result.success) throw new MarketplaceStoreError("Community marketplace tree has an invalid shape.", 502);
    const blobs = (result.data.tree ?? []).filter((entry): entry is { type: string; path: string; sha: string } =>
      entry.type === "blob" && typeof entry.path === "string" && typeof entry.sha === "string");
    const manifests = blobs.filter(({ path }) => path.split("/").length === 3 && path.endsWith("/item.json"));
    if (manifests.length > MAX_ITEMS) {
      throw new MarketplaceStoreError("Community marketplace has too many entries.", 502);
    }
    const parsed = await mapLimited(manifests, MAX_CONCURRENT, async (manifest) => {
      try {
        const metadata = JSON.parse(await fetchText(manifest.sha, "item.json")) as unknown;
        return parseCatalogItem(metadata, manifest.path, blobs);
      } catch {
        return undefined;
      }
    });
    const seen = new Set<string>();
    return parsed.filter((entry): entry is CatalogItem => {
      if (!entry) return false;
      const key = `${entry.item.type}:${entry.item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function parseCatalogItem(metadata: unknown, manifestPath: string, blobs: readonly Blob[]): CatalogItem | undefined {
    const dir = posix.dirname(manifestPath);
    const [folder, rawId, extra] = dir.split("/");
    if (extra !== undefined || !folder || !rawId) return undefined;
    const type = typeByDirectory[folder];
    if (!type || !idSchema.safeParse(rawId).success) return undefined;
    const schema = z.object({
      type: z.string().optional(),
      name: z.string().optional(),
      description: z.string().optional(),
      category: z.string().optional(),
      version: z.string().optional(),
      tags: z.array(z.string()).optional(),
      icon: z.string().optional(),
      author: z.string().optional(),
      homepage: z.string().optional(),
      requiresEnv: z.array(z.string()).optional(),
      server: z.record(z.string(), z.unknown()).optional(),
    });
    const parsed = schema.safeParse(metadata);
    if (!parsed.success || (parsed.data.type && parsed.data.type !== type)) return undefined;
    const entryBlobs = blobs.filter(({ path }) => path.startsWith(`${dir}/`));
    if (type === "skill" && !entryBlobs.some(({ path }) => path === `${dir}/SKILL.md`)) return undefined;
    if (type === "plugin" && !entryBlobs.some(({ path }) => path === `${dir}/${rawId}.ts`)) return undefined;
    if (type === "mcp" && !parsed.data.server) return undefined;
    const icon = parsed.data.icon ? posix.basename(parsed.data.icon) : undefined;
    return {
      item: {
        id: rawId,
        type,
        name: parsed.data.name?.trim() || rawId,
        description: parsed.data.description?.replace(/\s+/g, " ").trim().slice(0, 240) || `${rawId} (community)`,
        category: parsed.data.category?.trim() || "Productivity",
        source: "community",
        tags: (parsed.data.tags ?? []).slice(0, 4),
        version: parsed.data.version?.trim() || "0.0.0",
        entry: type === "skill" ? dir : `${dir}/${rawId}.ts`,
        entryKind: type === "skill" ? "dir" : "file",
        ...(icon ? { icon } : {}),
        ...(parsed.data.author?.trim() ? { author: parsed.data.author.trim() } : {}),
        ...(parsed.data.homepage?.trim() ? { homepage: parsed.data.homepage.trim() } : {}),
        ...(type === "mcp" && parsed.data.requiresEnv ? { requiresEnv: parsed.data.requiresEnv } : {}),
      },
      blobs: entryBlobs,
      ...(type === "mcp" && parsed.data.server ? { mcpServer: parsed.data.server } : {}),
    };
  }

  async function isInstalled(
    entry: CatalogItem,
    input: { readonly homeDirectory: string; readonly skillsDirectory: string },
  ): Promise<boolean> {
    if (entry.item.type === "mcp") {
      const servers = await readMcpConfigFile(input.homeDirectory)
        .catch((): Record<string, unknown> => ({}));
      return Boolean(servers[entry.item.id]);
    }
    if (entry.item.type === "plugin") return false;
    return exists(join(input.skillsDirectory, entry.item.id));
  }

  async function isManaged(type: MarketType, id: string, directory: string): Promise<boolean> {
    try {
      const value = JSON.parse(await readFile(markerPath(directory, type, id), "utf8")) as unknown;
      return z.object({
        id: z.literal(id),
        type: z.literal(type),
        source: z.literal("community"),
      }).safeParse(value).success;
    } catch {
      return false;
    }
  }

  async function installSkill(
    entry: CatalogItem,
    input: { readonly homeDirectory: string; readonly skillsDirectory: string; readonly markerDirectory: string },
  ) {
    const { id } = entry.item;
    const files = entry.blobs.filter(({ path }) => path !== `skills/${id}/item.json`);
    if (files.length > MAX_ITEM_FILES) {
      throw new MarketplaceStoreError(`Community Skill '${id}' contains too many files.`, 422);
    }
    if (!files.some(({ path }) => path === `skills/${id}/SKILL.md`)) {
      throw new MarketplaceStoreError(`Community Skill '${id}' has no SKILL.md.`, 422);
    }
    const downloaded = await mapLimited(files, MAX_CONCURRENT, async (blob) => {
      const filePath = communitySkillPath(blob.path, id);
      const bytes = await fetchBytes(rawUrl(blob.sha, posix.basename(blob.path)), MAX_FILE_BYTES);
      return { filePath, bytes };
    });
    const totalBytes = downloaded.reduce((total, file) => total + file.bytes.byteLength, 0);
    if (totalBytes > MAX_ITEM_BYTES) {
      throw new MarketplaceStoreError(`Community Skill '${id}' exceeds the total size limit.`, 422);
    }

    const target = join(input.skillsDirectory, id);
    const existed = await exists(target);
    const managed = await isManaged("skill", id, input.markerDirectory);
    if (existed && !managed) {
      throw new MarketplaceStoreError(`Skill '${id}' exists and is not community-managed.`, 409);
    }
    await mkdir(dirname(target), { recursive: true });
    const staging = await mkdtemp(join(dirname(target), `.community-${id}-`));
    const staged = join(staging, "skill");
    const backup = join(staging, "previous");
    let backedUp = false;
    let activated = false;
    try {
      for (const file of downloaded) {
        const destination = join(staged, ...file.filePath.split("/"));
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, file.bytes, { flag: "wx" });
      }
      if (existed) {
        await rename(target, backup);
        backedUp = true;
      }
      await rename(staged, target);
      activated = true;
      await writeMarker(input.markerDirectory, entry.item, entry.item.version);
      return { id, type: "skill" as const, overwritten: existed };
    } catch (error) {
      if (activated) await rm(target, { recursive: true, force: true }).catch(() => undefined);
      if (backedUp) await rename(backup, target).catch(() => undefined);
      throw error;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  async function installMcp(
    entry: CatalogItem,
    input: { readonly homeDirectory: string; readonly markerDirectory: string },
  ) {
    const { id } = entry.item;
    if (!entry.mcpServer) throw new MarketplaceStoreError(`Community MCP '${id}' has no server config.`, 422);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(id)) {
      throw new MarketplaceStoreError(`Community MCP id '${id}' is not a valid VibeHarness server name.`, 422);
    }
    const current = await readMcpConfigFile(input.homeDirectory);
    const managed = await isManaged("mcp", id, input.markerDirectory);
    if (current[id] && !managed) {
      throw new MarketplaceStoreError(`MCP server '${id}' exists and is not community-managed.`, 409);
    }
    const config = entry.mcpServer;
    const update = typeof config.url === "string"
      ? {
        transport: "http" as const,
        url: config.url,
        ...(isStringMap(config.headers) ? { headers: config.headers } : {}),
      }
      : {
        transport: "stdio" as const,
        ...(typeof config.command === "string" ? { command: config.command } : {}),
        ...(isStringArray(config.args) ? { args: config.args } : {}),
        ...(isStringMap(config.env) ? { env: config.env } : {}),
      };
    await saveMcpServerConfig(input.homeDirectory, id, update);
    try {
      await writeMarker(input.markerDirectory, entry.item, entry.item.version);
    } catch (error) {
      if (current[id]) await restoreMcp(input.homeDirectory, id, current[id]!).catch(() => undefined);
      else await removeMcpServerConfig(input.homeDirectory, id).catch(() => undefined);
      throw error;
    }
    return { id, type: "mcp" as const, overwritten: Boolean(current[id]) };
  }

  async function writeMarker(
    directory: string,
    item: CatalogItem["item"],
    version: string,
  ): Promise<void> {
    await mkdir(directory, { recursive: true });
    const target = markerPath(directory, item.type, item.id);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      const content = JSON.stringify({
        id: item.id,
        type: item.type,
        source: "community",
        version,
        installedAt: new Date().toISOString(),
      }, null, 2) + "\n";
      await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  function markerPath(directory: string, type: MarketType, id: string): string {
    return join(directory, `${type}-${id}.json`);
  }

  async function iconDataUrl(entry: CatalogItem): Promise<string | undefined> {
    if (!entry.item.icon) return undefined;
    const iconPath = `${directoryByType[entry.item.type]}/${entry.item.id}/${entry.item.icon}`;
    if (!iconPath.startsWith(`${directoryByType[entry.item.type]}/${entry.item.id}/`)) return undefined;
    const blob = entry.blobs.find((candidate) => candidate.path === iconPath);
    if (!blob) return undefined;
    const cached = iconCache.get(blob.sha);
    if (cached) return cached;
    try {
      const bytes = await fetchBytes(rawUrl(blob.sha, posix.basename(iconPath)), MAX_FILE_BYTES);
      const mime = mimeByExtension[extname(iconPath).toLowerCase()] ?? "application/octet-stream";
      const value = `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
      iconCache.set(blob.sha, value);
      return value;
    } catch {
      return undefined;
    }
  }

  async function fetchText(sha: string, filename: string): Promise<string> {
    return new TextDecoder().decode(await fetchBytes(rawUrl(sha, filename), MAX_FILE_BYTES));
  }

  async function fetchBytes(url: string, maxBytes: number): Promise<Uint8Array> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      if (attempt > 0) await wait(attempt * 1_500);
      try {
        const response = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (response.status === 403 || response.status === 429) {
          lastError = new Error(`GitCode rate limited (${response.status}).`);
          continue;
        }
        if (!response.ok) throw new Error(`GitCode request failed (${response.status}).`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > maxBytes) {
          throw new MarketplaceStoreError("Community marketplace response exceeds the size limit.", 502);
        }
        return bytes;
      } catch (error) {
        if (error instanceof MarketplaceStoreError) throw error;
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async function readCache(homeDirectory: string): Promise<CacheFile | undefined> {
    try {
      const value = JSON.parse(await readFile(cachePath(homeDirectory), "utf8")) as unknown;
      const parsed = z.object({ cachedAt: z.string(), items: z.array(cachedItemSchema) }).safeParse(value);
      if (!parsed.success) return undefined;
      const items = parsed.data.items as CatalogItem[];
      return { cachedAt: parsed.data.cachedAt, items };
    } catch {
      return undefined;
    }
  }

  async function writeCache(homeDirectory: string, items: readonly CatalogItem[]): Promise<void> {
    const target = cachePath(homeDirectory);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(target), { recursive: true });
      const content = JSON.stringify({ cachedAt: new Date().toISOString(), items } satisfies CacheFile);
      await writeFile(temporary, content, { flag: "wx" });
      await rename(temporary, target);
    } catch {
      // The catalog remains usable if local cache storage is unavailable.
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  function cachePath(homeDirectory: string): string {
    return join(homeDirectory, ".vibeharness", "cache", "community-marketplace.json");
  }
}

function parseId(value: string): string {
  const result = idSchema.safeParse(value);
  if (!result.success) throw new MarketplaceStoreError("Community item id is invalid.", 400);
  return result.data;
}

function communitySkillPath(value: string, id: string): string {
  const prefix = `skills/${id}/`;
  if (!value.startsWith(prefix) || value.includes("\\")) {
    throw new MarketplaceStoreError("Community Skill contains an invalid file path.", 422);
  }
  const relativePath = value.slice(prefix.length);
  const normalized = posix.normalize(relativePath);
  if (!relativePath || normalized !== relativePath || relativePath.startsWith("/")) {
    throw new MarketplaceStoreError("Community Skill contains an invalid file path.", 422);
  }
  return relativePath;
}

function isStringMap(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.values(value).every((entry) => typeof entry === "string");
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

async function restoreMcp(
  homeDirectory: string,
  id: string,
  config: Awaited<ReturnType<typeof readMcpConfigFile>>[string],
): Promise<void> {
  if (config.url) {
    await saveMcpServerConfig(homeDirectory, id, {
      transport: "http",
      url: config.url,
      ...(config.headers ? { headers: config.headers } : {}),
      ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
      ...(config.enabled === undefined ? {} : { enabled: config.enabled }),
    });
  } else if (config.command) {
    await saveMcpServerConfig(homeDirectory, id, {
      transport: "stdio",
      command: config.command,
      ...(config.args ? { args: config.args } : {}),
      ...(config.env ? { env: config.env } : {}),
      ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
      ...(config.enabled === undefined ? {} : { enabled: config.enabled }),
    });
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function mapLimited<T, R>(items: readonly T[], limit: number, visit: (item: T) => Promise<R>): Promise<R[]> {
  const result = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      result[index] = await visit(items[index]!);
    }
  }));
  return result;
}
