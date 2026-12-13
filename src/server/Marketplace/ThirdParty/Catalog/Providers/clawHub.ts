import { z } from "zod";
import { MarketplaceStoreError } from "../../../marketplaceStore.js";
import { fetchJson, fetchText, skillBody } from "../http.js";
import type {
  ProviderDetail,
  ProviderOptions,
  ProviderPage,
  ThirdPartyFile,
  ThirdPartyItem,
  ThirdPartyProvider,
} from "../catalogTypes.js";

const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i).refine((slug) => !slug.includes(".."));

const listSchema = z.object({
  items: z.array(z.object({
    slug: slugSchema,
    displayName: z.string().optional(),
    summary: z.string().optional(),
    topics: z.array(z.string()).optional(),
    stats: z.object({ downloads: z.number().optional() }).optional(),
    updatedAt: z.number().optional(),
    latestVersion: z.object({ version: z.string().optional() }).optional(),
  })).optional(),
  nextCursor: z.string().optional(),
});

const searchSchema = z.object({
  results: z.array(z.object({
    slug: slugSchema,
    source: z.string().optional(),
    install: z.object({ kind: z.string().optional() }).optional(),
    displayName: z.string().optional(),
    summary: z.string().optional(),
    downloads: z.number().optional(),
    updatedAt: z.number().optional(),
    ownerHandle: z.string().optional(),
  })).optional(),
});

const detailSchema = z.object({
  skill: z.object({
    slug: slugSchema,
    displayName: z.string().optional(),
    summary: z.string().optional(),
    description: z.string().optional(),
    topics: z.array(z.string()).optional(),
    stats: z.object({ downloads: z.number().optional() }).optional(),
    updatedAt: z.number().optional(),
    latestVersion: z.object({ version: z.string().optional() }).optional(),
  }).optional(),
  latestVersion: z.object({ version: z.string().optional() }).optional(),
});

const versionSchema = z.object({
  version: z.object({
    files: z.array(z.object({
      path: z.string(),
      size: z.number(),
      sha256: z.string().optional(),
    })).optional(),
  }).optional(),
});

export function createClawHubProvider(options: ProviderOptions): ThirdPartyProvider {
  const baseUrl = new URL(options.baseUrl);
  const ownerBySlug = new Map<string, string>();

  function makeItem(slug: string, item: {
    readonly displayName?: string;
    readonly summary?: string;
    readonly topics?: readonly string[];
    readonly downloads?: number;
    readonly updatedAt?: number;
    readonly version?: string;
  }): ThirdPartyItem {
    return {
      id: `clawhub-${slug}`,
      type: "skill",
      name: item.displayName || slug,
      description: (item.summary || "").replace(/\s+/g, " ").trim().slice(0, 240),
      category: "第三方",
      source: "clawhub",
      upstream: "clawhub",
      slug,
      tags: (item.topics ?? []).slice(0, 4),
      version: item.version || "0.0.0",
      entry: "",
      entryKind: "dir",
      ...(item.downloads === undefined ? {} : { downloads: item.downloads }),
      ...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
    };
  }

  async function fetchSlugText(url: URL, slug: string): Promise<string> {
    const knownOwner = ownerBySlug.get(slug);
    if (knownOwner && !url.searchParams.has("owner")) url.searchParams.set("owner", knownOwner);
    const text = await fetchText({ ...options, url: url.toString(), passThroughStatuses: [409] });
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return text;
    }
    const ambiguous = z.object({
      code: z.literal("AMBIGUOUS_SKILL_SLUG"),
      matches: z.array(z.object({ ownerHandle: z.string().optional() })).optional(),
    }).safeParse(parsed);
    if (!ambiguous.success) return text;
    const owner = ambiguous.data.matches?.[0]?.ownerHandle;
    if (!owner) throw new MarketplaceStoreError(`ClawHub could not resolve owner for '${slug}'.`, 502);
    ownerBySlug.set(slug, owner);
    url.searchParams.set("owner", owner);
    return fetchText({ ...options, url: url.toString() });
  }

  return {
    source: "clawhub",
    async list(query, cursor): Promise<ProviderPage> {
      if (query) {
        const url = new URL("/api/v1/search", baseUrl);
        url.searchParams.set("q", query);
        const raw = await fetchJson({ ...options, url: url.toString() });
        const result = searchSchema.safeParse(raw);
        if (!result.success) throw new MarketplaceStoreError("ClawHub search payload has an invalid shape.", 502);
        const items = (result.data.results ?? [])
          .filter((item) => (item.source === undefined || item.source === "clawhub")
            && (item.install?.kind === undefined || item.install.kind === "clawhub"))
          .slice(0, 50)
          .map((item) => makeItem(item.slug, {
            ...(item.displayName ? { displayName: item.displayName } : {}),
            ...(item.summary ? { summary: item.summary } : {}),
            ...(item.downloads === undefined ? {} : { downloads: item.downloads }),
            ...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
          }));
        return { items };
      }
      const url = new URL("/api/v1/skills", baseUrl);
      url.searchParams.set("limit", "50");
      url.searchParams.set("sort", "downloads");
      if (cursor) url.searchParams.set("cursor", cursor);
      const result = listSchema.safeParse(await fetchJson({ ...options, url: url.toString() }));
      if (!result.success) throw new MarketplaceStoreError("ClawHub list payload has an invalid shape.", 502);
      return {
        items: (result.data.items ?? []).map((item) => makeItem(item.slug, {
          ...(item.displayName ? { displayName: item.displayName } : {}),
          ...(item.summary ? { summary: item.summary } : {}),
          ...(item.topics ? { topics: item.topics } : {}),
          ...(item.stats?.downloads === undefined ? {} : { downloads: item.stats.downloads }),
          ...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
          ...(item.latestVersion?.version ? { version: item.latestVersion.version } : {}),
        })),
        ...(result.data.nextCursor ? { nextCursor: result.data.nextCursor } : {}),
      };
    },

    async detail(slug): Promise<ProviderDetail> {
      assertSlug(slug);
      const detailUrl = new URL(`/api/v1/skills/${encodeURIComponent(slug)}`, baseUrl);
      const detailResult = detailSchema.safeParse(JSON.parse(await fetchSlugText(detailUrl, slug)));
      if (!detailResult.success || !detailResult.data.skill) {
        throw new MarketplaceStoreError(`ClawHub Skill '${slug}' was not found.`, 404);
      }
      const skill = detailResult.data.skill;
      const version = detailResult.data.latestVersion?.version ?? skill.latestVersion?.version;
      let files: readonly ThirdPartyFile[] = [];
      if (version) {
        try {
          const versionUrl = new URL(
            `/api/v1/skills/${encodeURIComponent(slug)}/versions/${encodeURIComponent(version)}`,
            baseUrl,
          );
          const parsed = versionSchema.safeParse(JSON.parse(await fetchSlugText(versionUrl, slug)));
          if (parsed.success) files = (parsed.data.version?.files ?? []).map((file) => ({
            path: file.path,
            size: file.size,
            ...(file.sha256 ? { sha256: file.sha256 } : {}),
          }));
        } catch {
          // Installation fetches the file manifest again and fails if it remains unavailable.
        }
      }
      const item = makeItem(slug, {
        ...(skill.displayName ? { displayName: skill.displayName } : {}),
        ...(skill.summary ? { summary: skill.summary } : {}),
        ...(skill.topics ? { topics: skill.topics } : {}),
        ...(skill.stats?.downloads === undefined ? {} : { downloads: skill.stats.downloads }),
        ...(skill.updatedAt === undefined ? {} : { updatedAt: skill.updatedAt }),
        ...(version ? { version } : {}),
      });
      const body = skill.description ? skillBody(skill.description) : undefined;
      return { item, files, ...(body ? { body } : {}) };
    },

    fetchFile(slug, filePath) {
      assertSlug(slug);
      const url = new URL(`/api/v1/skills/${encodeURIComponent(slug)}/file`, baseUrl);
      url.searchParams.set("path", filePath);
      return fetchSlugText(url, slug);
    },
  };
}

function assertSlug(slug: string): void {
  if (!slugSchema.safeParse(slug).success) {
    throw new MarketplaceStoreError("ClawHub Skill slug is invalid.", 400);
  }
}
