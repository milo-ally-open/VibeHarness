import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  readMcpConfigFile,
  type McpServerConfig,
  type McpServerStatus,
} from "@vibeharness/agent";
import { z } from "zod";
import { listManualMcpMarkers } from "./manualMcp.js";

const markerSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/i),
  type: z.enum(["skill", "mcp"]),
  source: z.string().min(1),
  installedAt: z.string().optional(),
  version: z.string().optional(),
});

export type ManagedMarketplaceEntry = {
  readonly id: string;
  readonly type: "skill" | "mcp";
  readonly name: string;
  readonly description: string;
  readonly category: "我的";
  readonly source: string;
  readonly tags: readonly string[];
  readonly version: string;
  readonly entry: "";
  readonly entryKind: "dir" | "file";
  readonly installed: boolean;
  readonly managed: true;
  readonly installable: false;
  readonly scope?: "user" | "workspace";
  readonly mcpStatus?: McpServerStatus["status"];
  readonly mcpEnabled?: boolean;
  readonly toolCount?: number;
  readonly error?: string;
  readonly missingEnv?: readonly string[];
  readonly oauthAuthorized?: boolean;
};

/** Lists locally owned marketplace entries without depending on remote catalog availability. */
export async function listManagedMarketplaceEntries(input: {
  readonly markerDirectory: string;
  readonly skillsDirectory: string;
  readonly homeDirectory: string;
  readonly workspaceRoot?: string;
  readonly mcpStatuses?: Readonly<Record<string, McpServerStatus>>;
}): Promise<readonly ManagedMarketplaceEntry[]> {
  const markerNames = await readdir(input.markerDirectory).catch(() => []);
  const markers = await Promise.all(markerNames.map(async (filename) => {
    const match = /^(skill|mcp)-([a-z0-9][a-z0-9._-]{0,127})\.json$/i.exec(filename);
    if (!match) return undefined;
    const path = join(input.markerDirectory, filename);
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isFile() || info.isSymbolicLink()) return undefined;
    const parsed = markerSchema.safeParse(await readFile(path, "utf8")
      .then((text) => JSON.parse(text) as unknown)
      .catch(() => undefined));
    if (!parsed.success || parsed.data.id !== match[2] || parsed.data.type !== match[1]!.toLowerCase()) {
      return undefined;
    }
    return parsed.data;
  }));

  const [mcpServers, workspaceServers, skillsRoot, manualMcpMarkers] = await Promise.all([
    readMcpConfigFile(input.homeDirectory)
      .catch(() => ({} as Record<string, McpServerConfig>)),
    input.workspaceRoot
      ? readMcpConfigFile(input.workspaceRoot)
        .catch(() => ({} as Record<string, McpServerConfig>))
      : Promise.resolve({} as Record<string, McpServerConfig>),
    realpath(input.skillsDirectory).catch(() => undefined),
    listManualMcpMarkers(input.markerDirectory),
  ]);
  const entries = await Promise.all(markers.filter((marker) => marker !== undefined).map(async (marker) => {
    if (marker.type === "mcp") {
      const status = input.mcpStatuses?.[marker.id];
      return {
        id: marker.id,
        type: "mcp" as const,
        name: marker.id,
        description: "",
        category: "我的" as const,
        source: marker.source,
        tags: [],
        version: marker.version ?? "local",
        entry: "" as const,
        entryKind: "file" as const,
        installed: Object.hasOwn(mcpServers, marker.id),
        managed: true as const,
        installable: false as const,
        ...(status ? {
          mcpStatus: status.status,
          toolCount: status.toolCount,
          ...(status.error ? { error: status.error } : {}),
          ...(status.oauthAuthorized ? { oauthAuthorized: true } : {}),
        } : {}),
      };
    }

    const skill = await readInstalledSkill(input.skillsDirectory, skillsRoot, marker.id);
    return {
      id: marker.id,
      type: "skill" as const,
      name: skill?.name ?? marker.id,
      description: skill?.description ?? "",
      category: "我的" as const,
      source: marker.source,
      tags: [],
      version: marker.version ?? "local",
      entry: "" as const,
      entryKind: "dir" as const,
      installed: skill !== undefined,
      managed: true as const,
      installable: false as const,
    };
  }));

  const managedMcpIds = new Set(entries.filter((entry) => entry.type === "mcp").map((entry) => entry.id));
  const manualEntries = manualMcpMarkers
    .filter((marker) => !managedMcpIds.has(marker.id))
    .map((marker): ManagedMarketplaceEntry => {
      const servers = marker.scope === "user" ? mcpServers : workspaceServers;
      const status = input.mcpStatuses?.[marker.id];
      return {
        id: marker.id,
        type: "mcp",
        name: marker.id,
        description: "",
        category: "我的",
        source: "manual",
        tags: [],
        version: "local",
        entry: "",
        entryKind: "file",
        installed: Object.hasOwn(servers, marker.id),
        managed: true,
        installable: false,
        scope: marker.scope,
        mcpEnabled: servers[marker.id]?.enabled !== false,
        ...(status?.oauthAuthorized ? { oauthAuthorized: true } : {}),
        ...(status ? {
          mcpStatus: status.status,
          toolCount: status.toolCount,
          ...(status.error ? { error: status.error } : {}),
          ...(status.missingEnv ? { missingEnv: status.missingEnv } : {}),
        } : {}),
      };
    });
  return [...entries, ...manualEntries].sort((left, right) => left.name.localeCompare(right.name));
}

export async function readManagedSkillDetail(input: {
  readonly markerDirectory: string;
  readonly skillsDirectory: string;
  readonly id: string;
}): Promise<string> {
  const parsedId = markerSchema.shape.id.safeParse(input.id);
  if (!parsedId.success) throw new Error("Managed Skill id is invalid.");
  const markerPath = join(input.markerDirectory, `skill-${parsedId.data}.json`);
  const markerInfo = await lstat(markerPath).catch(() => undefined);
  if (!markerInfo?.isFile() || markerInfo.isSymbolicLink()) {
    throw new Error(`Skill '${parsedId.data}' is not marketplace-managed.`);
  }
  const marker = markerSchema.safeParse(await readFile(markerPath, "utf8")
    .then((text) => JSON.parse(text) as unknown)
    .catch(() => undefined));
  if (!marker.success || marker.data.id !== parsedId.data || marker.data.type !== "skill") {
    throw new Error(`Skill '${parsedId.data}' is not marketplace-managed.`);
  }

  const canonicalRoot = await realpath(input.skillsDirectory).catch(() => undefined);
  const skill = await readInstalledSkill(input.skillsDirectory, canonicalRoot, parsedId.data);
  if (!skill) throw new Error(`Managed Skill '${parsedId.data}' is missing or unsafe.`);
  const skillPath = join(input.skillsDirectory, parsedId.data, "SKILL.md");
  const raw = await readFile(skillPath, "utf8");
  const normalized = raw.replace(/\r\n/g, "\n");
  const end = normalized.startsWith("---\n") ? normalized.indexOf("\n---", 4) : -1;
  const body = (end >= 0 ? normalized.slice(end + 4) : normalized).replace(/^\n+/, "").trim();
  return body.length > 59_999 ? `${body.slice(0, 59_999)}…` : body;
}

async function readInstalledSkill(
  skillsDirectory: string,
  canonicalRoot: string | undefined,
  id: string,
): Promise<{ readonly name: string; readonly description: string } | undefined> {
  if (!canonicalRoot) return undefined;
  const skillDirectory = join(skillsDirectory, id);
  const directoryInfo = await lstat(skillDirectory).catch(() => undefined);
  if (!directoryInfo?.isDirectory() || directoryInfo.isSymbolicLink()) return undefined;
  const canonicalDirectory = await realpath(skillDirectory).catch(() => undefined);
  if (!canonicalDirectory || !isWithin(canonicalRoot, canonicalDirectory)) return undefined;

  const skillPath = join(canonicalDirectory, "SKILL.md");
  const skillInfo = await lstat(skillPath).catch(() => undefined);
  if (!skillInfo?.isFile() || skillInfo.isSymbolicLink() || skillInfo.size > 256 * 1024) return undefined;
  const contents = await readFile(skillPath, "utf8").catch(() => undefined);
  if (contents === undefined) return undefined;
  return parseSkillHeader(contents, id);
}

function parseSkillHeader(contents: string, fallbackName: string) {
  const normalized = contents.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { name: fallbackName, description: "" };
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return { name: fallbackName, description: "" };
  const fields = new Map<string, string>();
  for (const line of normalized.slice(4, end).split("\n")) {
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    fields.set(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim());
  }
  return {
    name: (fields.get("name") || fallbackName).slice(0, 160),
    description: (fields.get("description") ?? "").replace(/\s+/g, " ").slice(0, 500),
  };
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}
