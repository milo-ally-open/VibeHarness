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

const skillSchema = z.object({
  slug: slugSchema,
  name: z.string().optional(),
  displayName: z.string().optional(),
  summary: z.string().optional(),
  summary_zh: z.string().optional(),
  description: z.string().optional(),
  description_zh: z.string().optional(),
  category: z.string().optional(),
  downloads: z.number().optional(),
  ownerName: z.string().optional(),
  version: z.string().optional(),
  updated_at: z.number().optional(),
  iconUrl: z.string().url().optional(),
});

const listSchema = z.object({
  code: z.number(),
  data: z.object({ skills: z.array(skillSchema).optional(), total: z.number().optional() }).optional(),
  message: z.string().optional(),
});

const detailSchema = z.object({
  skill: skillSchema.optional(),
  owner: z.object({ handle: z.string().optional() }).optional(),
  latestVersion: z.object({ version: z.string().optional() }).optional(),
});

const filesSchema = z.object({
  files: z.array(z.object({ path: z.string(), size: z.number(), sha256: z.string().optional() })).optional(),
});

export function createSkillHubProvider(options: ProviderOptions): ThirdPartyProvider {
  const baseUrl = new URL(options.baseUrl);

  function makeItem(skill: z.infer<typeof skillSchema>): ThirdPartyItem {
    const description = skill.description_zh
      || skill.description
      || skill.summary_zh
      || skill.summary
      || "";
    return {
      id: `skillhub-${skill.slug}`,
      type: "skill",
      name: skill.name || skill.displayName || skill.slug,
      description: description.replace(/\s+/g, " ").trim().slice(0, 240),
      category: "第三方",
      source: "skillhub",
      upstream: "skillhub",
      slug: skill.slug,
      tags: [],
      version: skill.version || "0.0.0",
      entry: "",
      entryKind: "dir",
      ...(skill.downloads === undefined ? {} : { downloads: skill.downloads }),
      ...(skill.updated_at === undefined ? {} : { updatedAt: skill.updated_at }),
      ...(skill.iconUrl ? { iconUrl: skill.iconUrl } : {}),
      ...(skill.ownerName ? { author: skill.ownerName } : {}),
    };
  }

  async function fetchFile(slug: string, filePath: string): Promise<string> {
    assertSlug(slug);
    const url = new URL(`/api/v1/skills/${encodeURIComponent(slug)}/file`, baseUrl);
    url.searchParams.set("path", filePath);
    return fetchText({ ...options, url: url.toString() });
  }

  return {
    source: "skillhub",
    async list(query, cursor): Promise<ProviderPage> {
      const page = Number.parseInt(cursor ?? "1", 10);
      const safePage = Number.isSafeInteger(page) && page > 0 ? Math.min(page, 100_000) : 1;
      const url = new URL("/api/skills", baseUrl);
      url.searchParams.set("page", String(safePage));
      url.searchParams.set("pageSize", "50");
      if (query) url.searchParams.set("keyword", query);
      const result = listSchema.safeParse(await fetchJson({ ...options, url: url.toString() }));
      if (!result.success || result.data.code !== 0 || !Array.isArray(result.data.data?.skills)) {
        throw new MarketplaceStoreError("SkillHub list payload has an invalid shape.", 502);
      }
      const total = result.data.data.total ?? 0;
      return {
        items: result.data.data.skills.map(makeItem),
        ...(safePage * 50 < total ? { nextCursor: String(safePage + 1) } : {}),
      };
    },

    async detail(slug): Promise<ProviderDetail> {
      assertSlug(slug);
      const url = new URL(`/api/v1/skills/${encodeURIComponent(slug)}`, baseUrl);
      const result = detailSchema.safeParse(await fetchJson({ ...options, url: url.toString() }));
      if (!result.success || !result.data.skill) {
        throw new MarketplaceStoreError(`SkillHub Skill '${slug}' was not found.`, 404);
      }
      let files: readonly ThirdPartyFile[] = [];
      try {
        const filesUrl = new URL(`/api/v1/skills/${encodeURIComponent(slug)}/files`, baseUrl);
        const fileList = filesSchema.safeParse(await fetchJson({ ...options, url: filesUrl.toString() }));
        if (fileList.success) files = (fileList.data.files ?? []).map((file) => ({
          path: file.path,
          size: file.size,
          ...(file.sha256 ? { sha256: file.sha256 } : {}),
        }));
      } catch {
        // Installation fetches the file manifest again and fails if it remains unavailable.
      }
      const item = makeItem(result.data.skill);
      let body: string | undefined;
      if (files.some((file) => file.path === "SKILL.md")) {
        try {
          body = skillBody(await fetchFile(slug, "SKILL.md"));
        } catch {
          // The short catalog description remains available if the body endpoint fails.
        }
      }
      return { item, files, ...(body ? { body } : {}) };
    },

    fetchFile,
  };
}

function assertSlug(slug: string): void {
  if (!slugSchema.safeParse(slug).success) {
    throw new MarketplaceStoreError("SkillHub Skill slug is invalid.", 400);
  }
}
