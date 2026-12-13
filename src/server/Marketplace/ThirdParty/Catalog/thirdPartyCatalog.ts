import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, posix } from "node:path";
import { z } from "zod";
import { MarketplaceStoreError } from "../../marketplaceStore.js";
import { createClawHubProvider } from "./Providers/clawHub.js";
import { createSkillHubProvider } from "./Providers/skillHub.js";
import type {
  FetchLike,
  ProviderPage,
  ThirdPartyEntry,
  ThirdPartyItem,
  ThirdPartySource,
  ThirdPartySourceFilter,
} from "./catalogTypes.js";

const PAGE_SIZE = 50;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_FILE_COUNT = 200;
const CACHE_TTL_MS = 10 * 60 * 1000;
const idSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/i).refine((id) => !id.includes(".."));
const sourceByPrefix: Record<string, ThirdPartySource> = {
  "clawhub-": "clawhub",
  "skillhub-": "skillhub",
};
const iconMimeTypes = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);

type CachedPage = { readonly page: ProviderPage; readonly cachedAt: number };
type InstalledMarker = { readonly id: string; readonly type: "skill"; readonly source: string; readonly version?: string };
type SourceStatus = "ok" | "failed";

export type ThirdPartyListResult = {
  readonly entries: readonly ThirdPartyEntry[];
  readonly sources: Readonly<Record<ThirdPartySource, SourceStatus>>;
  readonly icons: Readonly<Record<string, string>>;
  readonly nextCursors: Partial<Record<ThirdPartySource, string>>;
};

export function createThirdPartyCatalog(options: {
  readonly fetch?: FetchLike;
  readonly retries?: number;
  readonly clawHubBaseUrl?: string;
  readonly skillHubBaseUrl?: string;
  readonly wait?: (milliseconds: number) => Promise<void>;
} = {}) {
  const fetchImpl = options.fetch ?? fetch;
  const retries = options.retries ?? 3;
  const wait = options.wait ?? ((milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const providerOptions = {
    fetch: fetchImpl,
    retries,
    wait,
  };
  const providers = {
    clawhub: createClawHubProvider({
      ...providerOptions,
      baseUrl: options.clawHubBaseUrl ?? "https://clawhub.ai",
    }),
    skillhub: createSkillHubProvider({
      ...providerOptions,
      baseUrl: options.skillHubBaseUrl ?? "https://api.skillhub.cn",
    }),
  };
  const iconCache = new Map<string, string>();
  const pageCache = new Map<string, CachedPage>();

  return {
    async list(input: {
      readonly homeDirectory: string;
      readonly skillsDirectory: string;
      readonly markerDirectory: string;
    }, query: {
      readonly query?: string;
      readonly source?: ThirdPartySourceFilter;
      readonly refresh?: boolean;
      readonly cursors?: Partial<Record<ThirdPartySource, string>>;
    } = {}): Promise<ThirdPartyListResult> {
      const normalizedQuery = query.query?.trim() || undefined;
      const availableSources = query.source === "clawhub" || query.source === "skillhub"
        ? [query.source]
        : ["clawhub", "skillhub"] as const;
      const requested = query.cursors
        ? availableSources.filter((source) => Boolean(query.cursors?.[source]))
        : availableSources;
      const sources: Record<ThirdPartySource, SourceStatus> = { clawhub: "ok", skillhub: "ok" };
      const nextCursors: Partial<Record<ThirdPartySource, string>> = {};
      const entries: ThirdPartyItem[] = [];
      const seen = new Set<string>();

      await Promise.all(requested.map(async (source) => {
        const cursor = query.cursors?.[source];
        const cacheKey = `${source}|${normalizedQuery ?? ""}`;
        try {
          let page: ProviderPage;
          if (cursor || query.refresh) {
            page = await providers[source].list(normalizedQuery, cursor);
          } else {
            const cached = pageCache.get(cacheKey);
            if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) page = cached.page;
            else {
              page = await providers[source].list(normalizedQuery, cursor);
              pageCache.set(cacheKey, { page, cachedAt: Date.now() });
            }
          }
          sources[source] = "ok";
          if (page.nextCursor) nextCursors[source] = page.nextCursor;
          for (const item of page.items) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            entries.push(item);
          }
        } catch {
          sources[source] = "failed";
        }
      }));

      if (!entries.length && requested.every((source) => sources[source] === "failed")) {
        throw new MarketplaceStoreError("All third-party Skill sources are unavailable.", 502);
      }

      const [annotated, iconPairs] = await Promise.all([
        Promise.all(entries.map(async (item) => {
          const installed = await exists(join(input.skillsDirectory, item.id));
          const marker = await readMarker(input.markerDirectory, item.id);
          return {
            ...item,
            channel: "thirdparty" as const,
            installed,
            managed: installed && marker?.source === "thirdparty",
            installable: true as const,
            ...(installed && marker?.version && marker.version !== item.version
              ? { updateAvailable: true }
              : {}),
          };
        })),
        mapLimited(entries.filter((item) => item.iconUrl), 12, async (item) => [
          item.id,
          await iconDataUrl(item.iconUrl!, item.source),
        ] as const),
      ]);
      const icons = Object.fromEntries(iconPairs.filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
        .map(([id, icon]) => [`skill:${id}`, icon]));
      annotated.sort((left, right) =>
        (right.downloads ?? 0) - (left.downloads ?? 0) || left.name.localeCompare(right.name));
      return { entries: annotated, sources, icons, nextCursors };
    },

    async detail(input: { readonly id: string; readonly markerDirectory: string; readonly skillsDirectory: string }) {
      const { source, slug } = parseThirdPartyId(input.id);
      const provider = providers[source];
      const result = await provider.detail(slug);
      const marker = await readMarker(input.markerDirectory, input.id);
      return {
        item: {
          ...result.item,
          channel: "thirdparty" as const,
          installed: await exists(join(input.skillsDirectory, input.id)),
          managed: marker?.source === "thirdparty",
          installable: true as const,
        },
        ...(result.body ? { detail: result.body } : {}),
      };
    },

    async install(input: {
      readonly id: string;
      readonly skillsDirectory: string;
      readonly markerDirectory: string;
    }) {
      const id = parseId(input.id);
      const { source, slug } = parseThirdPartyId(id);
      const provider = providers[source];
      const target = join(input.skillsDirectory, id);
      const existing = await exists(target);
      const marker = await readMarker(input.markerDirectory, id);
      const managed = marker?.source === "thirdparty" && marker.id === id;
      if (existing && !managed) {
        throw new MarketplaceStoreError(`Skill '${id}' exists and is not third-party managed.`, 409);
      }

      const detail = await provider.detail(slug);
      const files = validateFileManifest(detail.files, id);
      const downloaded = await downloadFiles(provider, slug, files);
      await mkdir(dirname(target), { recursive: true });
      const stagingRoot = await mkdtemp(join(dirname(target), `.thirdparty-${id}-`));
      const stagedTarget = join(stagingRoot, "skill");
      const backup = join(stagingRoot, "previous");
      let backedUp = false;
      let activated = false;
      try {
        for (const file of downloaded) {
          const destination = join(stagedTarget, ...file.path.split("/"));
          await mkdir(dirname(destination), { recursive: true });
          await writeFile(destination, file.content, { flag: "wx" });
        }
        if (existing) {
          await rename(target, backup);
          backedUp = true;
        }
        await rename(stagedTarget, target);
        activated = true;
        await writeManagedMarker(input.markerDirectory, id, detail.item.version);
        return { id, type: "skill" as const, overwritten: existing };
      } catch (error) {
        if (activated) await rm(target, { recursive: true, force: true }).catch(() => undefined);
        if (backedUp) await rename(backup, target).catch(() => undefined);
        throw error;
      } finally {
        await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };

  async function iconDataUrl(urlText: string, source: ThirdPartySource): Promise<string | undefined> {
    const cached = iconCache.get(urlText);
    if (cached) return cached;
    try {
      const iconUrl = new URL(urlText);
      const providerUrl = new URL(source === "clawhub"
        ? options.clawHubBaseUrl ?? "https://clawhub.ai"
        : options.skillHubBaseUrl ?? "https://api.skillhub.cn");
      if (iconUrl.origin !== providerUrl.origin || !["https:", "http:"].includes(iconUrl.protocol)) return undefined;
      const response = await fetchImpl(iconUrl.toString(), { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return undefined;
      const mimeType = response.headers.get("content-type")?.split(";")[0]?.toLowerCase();
      if (!mimeType || !iconMimeTypes.has(mimeType)) return undefined;
      const contentLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > 512 * 1024) return undefined;
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.byteLength > 512 * 1024) return undefined;
      const value = `data:${mimeType};base64,${Buffer.from(data).toString("base64")}`;
      iconCache.set(urlText, value);
      return value;
    } catch {
      return undefined;
    }
  }
}

function parseThirdPartyId(id: string) {
  const safeId = parseId(id);
  for (const [prefix, source] of Object.entries(sourceByPrefix)) {
    if (!safeId.startsWith(prefix)) continue;
    const slug = safeId.slice(prefix.length);
    if (!slug || !idSchema.safeParse(slug).success) break;
    return { source, slug };
  }
  throw new MarketplaceStoreError("Third-party Skill id must start with clawhub- or skillhub-.", 400);
}

function parseId(value: string): string {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw new MarketplaceStoreError("Third-party Skill id is invalid.", 400);
  return parsed.data;
}

async function readMarker(directory: string, id: string): Promise<InstalledMarker | undefined> {
  try {
    const value = JSON.parse(await readFile(markerPath(directory, id), "utf8")) as unknown;
    const parsed = z.object({
      id: z.literal(id),
      type: z.literal("skill"),
      source: z.string(),
      version: z.string().optional(),
    }).safeParse(value);
    if (!parsed.success) return undefined;
    return {
      id: parsed.data.id,
      type: parsed.data.type,
      source: parsed.data.source,
      ...(parsed.data.version ? { version: parsed.data.version } : {}),
    };
  } catch {
    return undefined;
  }
}

async function writeManagedMarker(directory: string, id: string, version: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const target = markerPath(directory, id);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const content = JSON.stringify({
      id,
      type: "skill",
      source: "thirdparty",
      version,
      installedAt: new Date().toISOString(),
    }, null, 2) + "\n";
    await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

function markerPath(directory: string, id: string): string {
  return join(directory, `skill-${id}.json`);
}

function validateFileManifest(files: readonly {
  readonly path: string;
  readonly size: number;
  readonly sha256?: string;
}[], id: string) {
  if (!files.length) throw new MarketplaceStoreError(`Third-party Skill '${id}' has no files.`, 404);
  if (!files.some((file) => file.path === "SKILL.md")) {
    throw new MarketplaceStoreError(`Third-party Skill '${id}' has no SKILL.md.`, 422);
  }
  if (files.length > MAX_FILE_COUNT) {
    throw new MarketplaceStoreError(`Third-party Skill '${id}' has too many files.`, 422);
  }
  const seen = new Set<string>();
  let declaredTotal = 0;
  for (const file of files) {
    const path = safeRelativePath(file.path);
    if (seen.has(path)) throw new MarketplaceStoreError(`Third-party Skill '${id}' has duplicate file paths.`, 422);
    seen.add(path);
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE_BYTES) {
      throw new MarketplaceStoreError(`Third-party file '${path}' has an invalid size.`, 422);
    }
    declaredTotal += file.size;
    if (declaredTotal > MAX_TOTAL_BYTES) {
      throw new MarketplaceStoreError(`Third-party Skill '${id}' exceeds the total size limit.`, 422);
    }
    if (file.sha256 && !/^[a-f0-9]{64}$/i.test(file.sha256)) {
      throw new MarketplaceStoreError(`Third-party file '${path}' has an invalid checksum.`, 422);
    }
  }
  return files.map((file) => ({ ...file, path: safeRelativePath(file.path) }));
}

async function downloadFiles(
  provider: { fetchFile(slug: string, path: string): Promise<string> },
  slug: string,
  files: readonly { readonly path: string; readonly size: number; readonly sha256?: string }[],
) {
  const downloaded: Array<{ path: string; content: Uint8Array }> = [];
  let total = 0;
  for (const file of files) {
    const content = await provider.fetchFile(slug, file.path);
    const bytes = new TextEncoder().encode(content);
    if (bytes.byteLength > MAX_FILE_BYTES) {
      throw new MarketplaceStoreError(`Third-party file '${file.path}' exceeds the size limit.`, 422);
    }
    total += bytes.byteLength;
    if (total > MAX_TOTAL_BYTES) throw new MarketplaceStoreError("Third-party Skill exceeds the total size limit.", 422);
    if (file.sha256 && createHash("sha256").update(bytes).digest("hex") !== file.sha256.toLowerCase()) {
      throw new MarketplaceStoreError(`Checksum mismatch for third-party file '${file.path}'.`, 422);
    }
    downloaded.push({ path: file.path, content: bytes });
  }
  return downloaded;
}

function safeRelativePath(filePath: string): string {
  if (!filePath || filePath.length > 512 || filePath.includes("\0") || filePath.includes("\\")
    || filePath.startsWith("/") || filePath.includes(":")) {
    throw new MarketplaceStoreError("Third-party Skill contains an unsafe file path.", 422);
  }
  const normalized = posix.normalize(filePath);
  if (normalized !== filePath || normalized === "." || normalized === ".."
    || normalized.startsWith("../") || normalized.split("/").some((part) =>
      !part || part === "." || part === ".." || /[<>:"|?*]/.test(part) || /[. ]$/.test(part))) {
    throw new MarketplaceStoreError("Third-party Skill contains an unsafe file path.", 422);
  }
  return normalized;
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
