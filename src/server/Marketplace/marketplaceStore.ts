import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  readMcpConfigFile,
  removeMcpServerConfig,
  saveMcpServerConfig,
} from "@vibeharness/agent";

const marketTypeSchema = z.enum(["plugin", "skill", "mcp"]);
const marketItemSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/i),
  type: marketTypeSchema,
  name: z.string().min(1),
  description: z.string(),
  category: z.string(),
  source: z.string(),
  tags: z.array(z.string()),
  version: z.string(),
  entry: z.string().min(1),
  entryKind: z.enum(["dir", "file"]),
  icon: z.string().optional(),
  usage: z.string().optional(),
  requiresEnv: z.array(z.string()).optional(),
});
const marketIndexSchema = z.object({ items: z.array(marketItemSchema) });
const markerSchema = z.object({
  id: z.string(),
  type: marketTypeSchema,
  source: z.string(),
  installedAt: z.string(),
});

export type MarketType = z.infer<typeof marketTypeSchema>;
export type MarketItem = z.infer<typeof marketItemSchema>;
export type MarketEntry = MarketItem & {
  readonly installed: boolean;
  readonly managed: boolean;
  readonly installable: boolean;
  readonly envReady?: boolean;
};
export type MarketplaceList = {
  readonly entries: readonly MarketEntry[];
  readonly icons: Readonly<Record<string, string>>;
};
export type MarketplaceInstallResult = {
  readonly id: string;
  readonly type: MarketType;
  readonly overwritten: boolean;
};

export class MarketplaceStoreError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

export function createMarketplaceStore(input: {
  readonly bundlesDirectory: string;
  readonly skillsDirectory: string;
  readonly extensionsDirectory?: string;
  readonly homeDirectory: string;
  readonly markerDirectory: string;
}) {
  const bundlesDirectory = resolve(input.bundlesDirectory);
  const skillsDirectory = resolve(input.skillsDirectory);
  const homeDirectory = resolve(input.homeDirectory);
  const extensionsDirectory = resolve(input.extensionsDirectory ?? join(homeDirectory, ".vibeharness", "extensions"));
  const markerDirectory = resolve(input.markerDirectory);
  const indexPath = join(bundlesDirectory, "index.json");
  async function isBundledSource(target: string): Promise<boolean> {
    const root = await realpath(bundlesDirectory).catch(() => undefined);
    return root !== undefined && isWithin(root, target);
  }

  async function loadItems(): Promise<MarketItem[]> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(indexPath, "utf8"));
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw new MarketplaceStoreError(`Could not read marketplace index: ${errorMessage(error)}`, 500);
    }
    const result = marketIndexSchema.safeParse(parsed);
    if (!result.success) throw new MarketplaceStoreError("Marketplace index has an invalid shape.", 500);
    return result.data.items;
  }

  function itemRoot(item: MarketItem): string {
    const root = resolve(bundlesDirectory, item.entry);
    const pathFromRoot = relative(bundlesDirectory, root);
    if (!pathFromRoot || pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`)
      || isAbsolute(pathFromRoot)) {
      throw new MarketplaceStoreError(`Marketplace entry '${item.id}' escapes the bundled catalog.`, 500);
    }
    return root;
  }

  function markerPath(type: MarketType, id: string): string {
    return join(markerDirectory, `${type}-${id}.json`);
  }

  async function hasMarker(type: MarketType, id: string): Promise<boolean> {
    const raw = await readFile(markerPath(type, id), "utf8").catch(() => undefined);
    if (!raw) return false;
    try {
      const marker = markerSchema.parse(JSON.parse(raw));
      return marker.id === id && marker.type === type;
    } catch {
      return false;
    }
  }

  async function isInstalled(item: MarketItem): Promise<boolean> {
    if (item.type === "mcp") {
      const servers = await readMcpConfigFile(homeDirectory).catch(() => ({} as Record<string, unknown>));
      return Boolean(servers[item.id]);
    }
    const target = item.type === "skill"
      ? join(skillsDirectory, item.id)
      : join(extensionsDirectory, item.id);
    return exists(target);
  }

  async function findItem(type: MarketType, id: string): Promise<MarketItem> {
    assertSafeId(id);
    const item = (await loadItems()).find((candidate) => candidate.type === type && candidate.id === id);
    if (!item) throw new MarketplaceStoreError(`Marketplace item '${type}/${id}' was not found.`, 404);
    return item;
  }

  return {
    async list(): Promise<MarketplaceList> {
      const items = await loadItems();
      const [entries, icons] = await Promise.all([
        Promise.all(items.map(async (item): Promise<MarketEntry> => ({
          ...item,
          installed: await isInstalled(item),
          managed: await hasMarker(item.type, item.id),
          installable: item.type !== "plugin" || item.entryKind === "dir",
          ...(item.type === "mcp" && item.requiresEnv
            ? { envReady: item.requiresEnv.every((key) => Boolean(process.env[key])) }
            : {}),
        }))),
        readBundledIcons(bundlesDirectory, items),
      ]);
      return { entries, icons };
    },

    async detail(type: MarketType, id: string): Promise<{ readonly item: MarketItem; readonly detail?: string }> {
      const item = await findItem(type, id);
      const entryRoot = itemRoot(item);
      const canonicalRoot = await realpath(entryRoot).catch(() => undefined);
      if (!canonicalRoot || !(await isBundledSource(canonicalRoot))) {
        throw new MarketplaceStoreError(`Marketplace item '${id}' has no safe bundled source.`, 404);
      }
      if (type === "skill") {
        const skillFile = join(canonicalRoot, "SKILL.md");
        const info = await lstat(skillFile).catch(() => undefined);
        if (!info?.isFile() || info.isSymbolicLink()) return { item };
        const raw = (await readFile(skillFile, "utf8")).replace(/\r\n/g, "\n");
        const end = raw.startsWith("---\n") ? raw.indexOf("\n---", 4) : -1;
        const body = (end >= 0 ? raw.slice(end + 4) : raw).trim();
        return { item, detail: body.length > 60_000 ? `${body.slice(0, 59_999)}…` : body };
      }
      return { item, ...(item.usage ? { detail: item.usage } : {}) };
    },

    async install(type: MarketType, id: string): Promise<MarketplaceInstallResult> {
      const item = await findItem(type, id);
      if (type === "plugin") {
        if (item.entryKind !== "dir") {
          throw new MarketplaceStoreError(
            "This bundled plugin uses a legacy single-file plugin API and has not been ported to VibeHarness yet.",
            422,
          );
        }
        return installDirectory(item, extensionsDirectory, "plugin.json", "Plugin");
      }
      if (type === "skill") {
        return installDirectory(item, skillsDirectory, "SKILL.md", "Skill");
      }
      return installMcp(item);
    },

    async uninstall(type: MarketType, id: string): Promise<void> {
      assertSafeId(id);
      if (!(await hasMarker(type, id))) {
        throw new MarketplaceStoreError(`Marketplace does not own '${type}/${id}'.`, 404);
      }
      if (type === "plugin") {
        const target = join(extensionsDirectory, id);
        await assertManagedDirectory(target, extensionsDirectory);
        await rm(target, { recursive: true, force: true });
      } else if (type === "skill") {
        const target = join(skillsDirectory, id);
        await assertManagedDirectory(target, skillsDirectory);
        await rm(target, { recursive: true, force: true });
      } else {
        await removeMcpServerConfig(homeDirectory, id);
      }
      await rm(markerPath(type, id), { force: true });
    },

    async syncManagedPlugins(): Promise<string[]> {
      const items = await loadItems();
      const updated: string[] = [];
      for (const item of items) {
        if (item.type !== "plugin") continue;
        if (!(await hasMarker("plugin", item.id))) continue;
        const target = join(extensionsDirectory, item.id);
        if (!(await exists(target))) continue;
        try {
          const source = await resolveBundledSource(item, "dir");
          if (!(await directoriesDiffer(source, target))) continue;
          await installDirectory(item, extensionsDirectory, "plugin.json", "Extension");
          updated.push(item.id);
        } catch {
          // Best-effort sync on startup; keep existing installation if bundled source is unavailable.
        }
      }
      return updated;
    },
  };

  async function installDirectory(
    item: MarketItem,
    destinationRoot: string,
    requiredFile: string,
    label: string,
  ) {
    const source = await resolveBundledSource(item, "dir");
    const requiredPath = join(source, requiredFile);
    const sourceInfo = await lstat(requiredPath).catch(() => undefined);
    if (!sourceInfo?.isFile() || sourceInfo.isSymbolicLink()) {
      throw new MarketplaceStoreError(`Bundled ${label.toLowerCase()} '${item.id}' has no regular ${requiredFile} file.`, 422);
    }
    await assertNoSymlinks(source);
    await mkdir(dirname(join(destinationRoot, item.id)), { recursive: true });
    const target = join(destinationRoot, item.id);
    const existed = await exists(target);
    const managed = await hasMarker(item.type, item.id);
    if (existed && !managed) {
      throw new MarketplaceStoreError(`${label} '${item.id}' already exists and is not marketplace-managed.`, 409);
    }
    const staging = await mkdtemp(join(dirname(target), `.marketplace-${item.id}-`));
    const stagedTarget = join(staging, item.type);
    const backup = join(staging, "previous");
    let backedUp = false;
    let activated = false;
    try {
      await copyTree(source, stagedTarget);
      if (existed) {
        await rename(target, backup);
        backedUp = true;
      }
      await rename(stagedTarget, target);
      activated = true;
      await writeMarker(item);
      return { id: item.id, type: item.type, overwritten: existed };
    } catch (error) {
      if (activated) await rm(target, { recursive: true, force: true }).catch(() => undefined);
      if (backedUp) await rename(backup, target).catch(() => undefined);
      throw error;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  async function installMcp(item: MarketItem) {
    const source = await resolveBundledSource(item, "file");
    const parsed: unknown = JSON.parse(await readFile(source, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.server)) {
      throw new MarketplaceStoreError(`Bundled MCP '${item.id}' has an invalid server configuration.`, 422);
    }
    const managed = await hasMarker("mcp", item.id);
    const current = await readMcpConfigFile(homeDirectory);
    if (current[item.id] && !managed) {
      throw new MarketplaceStoreError(`MCP server '${item.id}' already exists and is not marketplace-managed.`, 409);
    }
    const server = parseMcpBundle(parsed.server);
    await saveMcpServerConfig(homeDirectory, item.id, server);
    try {
      await writeMarker(item);
    } catch (error) {
      if (current[item.id]) {
        await saveMcpServerConfig(homeDirectory, item.id, restoreMcpServer(current[item.id]!))
          .catch(() => undefined);
      } else {
        await removeMcpServerConfig(homeDirectory, item.id).catch(() => undefined);
      }
      throw error;
    }
    return { id: item.id, type: item.type, overwritten: Boolean(current[item.id]) };
  }

  async function resolveBundledSource(item: MarketItem, expected: "dir" | "file"): Promise<string> {
    if (item.entryKind !== expected) {
      throw new MarketplaceStoreError(`Marketplace item '${item.id}' has an invalid entry kind.`, 422);
    }
    const target = itemRoot(item);
    const canonical = await realpath(target).catch(() => undefined);
    if (!canonical || !(await isBundledSource(canonical))) {
      throw new MarketplaceStoreError(`Marketplace item '${item.id}' has no safe bundled source.`, 404);
    }
    const info = await lstat(canonical);
    if (expected === "dir" ? !info.isDirectory() : !info.isFile()) {
      throw new MarketplaceStoreError(`Marketplace item '${item.id}' source has the wrong type.`, 422);
    }
    return canonical;
  }

  async function writeMarker(item: MarketItem): Promise<void> {
    await mkdir(markerDirectory, { recursive: true });
    const target = markerPath(item.type, item.id);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify({
        id: item.id,
        type: item.type,
        source: item.source,
        installedAt: new Date().toISOString(),
      }, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

async function readBundledIcons(
  bundlesDirectory: string,
  items: readonly MarketItem[],
): Promise<Record<string, string>> {
  const icons: Record<string, string> = {};
  await Promise.all(items.filter((item) => item.icon).map(async (item) => {
    const icon = item.icon!;
    const candidate = resolve(bundlesDirectory, icon);
    if (!isWithin(bundlesDirectory, candidate)) return;
    const info = await lstat(candidate).catch(() => undefined);
    if (!info?.isFile() || info.isSymbolicLink() || info.size > 1_000_000) return;
    const mimeByExtension: Record<string, string> = {
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".webp": "image/webp",
      ".ico": "image/x-icon",
    };
    const mime = mimeByExtension[extname(icon).toLowerCase()];
    if (!mime) return;
    const data = await readFile(candidate);
    icons[`${item.type}:${item.id}`] = `data:${mime};base64,${data.toString("base64")}`;
  }));
  return icons;
}

async function assertNoSymlinks(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      throw new MarketplaceStoreError(
        `Bundled skill contains a symbolic link: ${entry.name}`,
        422,
      );
    }
    if (entry.isDirectory()) await assertNoSymlinks(join(directory, entry.name));
  }
}

async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      throw new MarketplaceStoreError(
        `Bundled skill contains a symbolic link: ${entry.name}`,
        422,
      );
    }
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await writeFile(to, await readFile(from), { flag: "wx" });
  }
}

function parseMcpBundle(value: Record<string, unknown>) {
  if (typeof value.url === "string") {
    return {
      transport: "http" as const,
      url: value.url,
      ...(isRecord(value.headers) ? { headers: stringRecord(value.headers) } : {}),
    };
  }
  if (typeof value.command === "string") {
    return {
      transport: "stdio" as const,
      command: value.command,
      ...(Array.isArray(value.args) ? { args: value.args.map(String) } : {}),
      ...(isRecord(value.env) ? { env: stringRecord(value.env) } : {}),
    };
  }
  throw new MarketplaceStoreError("MCP bundle must configure a URL or command.", 422);
}

function restoreMcpServer(value: {
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly url?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly enabled?: boolean | undefined;
}) {
  return value.url
    ? {
        transport: "http" as const,
        url: value.url,
        ...(value.headers ? { headers: { ...value.headers } } : {}),
        ...(value.timeoutMs === undefined ? {} : { timeoutMs: value.timeoutMs }),
        ...(value.enabled === undefined ? {} : { enabled: value.enabled }),
      }
    : {
        transport: "stdio" as const,
        command: value.command!,
        ...(value.args ? { args: [...value.args] } : {}),
        ...(value.env ? { env: { ...value.env } } : {}),
        ...(value.timeoutMs === undefined ? {} : { timeoutMs: value.timeoutMs }),
        ...(value.enabled === undefined ? {} : { enabled: value.enabled }),
      };
}

function stringRecord(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, String(item)]));
}

async function assertManagedDirectory(target: string, parent: string): Promise<void> {
  const info = await lstat(target).catch(() => undefined);
  if (!info) return;
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new MarketplaceStoreError("Marketplace skill target is not a regular directory.", 409);
  }
  const [canonicalParent, canonicalTarget] = await Promise.all([realpath(parent), realpath(target)]);
  if (!isWithin(canonicalParent, canonicalTarget) || canonicalParent === canonicalTarget) {
    throw new MarketplaceStoreError("Marketplace skill target escapes its managed directory.", 400);
  }
}

function assertSafeId(value: string): void {
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value) || value.includes("..")) {
    throw new MarketplaceStoreError("Marketplace item id is invalid.", 400);
  }
}

function isWithin(parent: string, candidate: string): boolean {
  const pathFromRoot = relative(resolve(parent), resolve(candidate));
  return pathFromRoot === "" || (
    pathFromRoot !== ".."
    && !pathFromRoot.startsWith(`..${sep}`)
    && !isAbsolute(pathFromRoot)
  );
}

async function directoriesDiffer(source: string, target: string): Promise<boolean> {
  const [srcEntries, dstEntries] = await Promise.all([
    readdir(source, { withFileTypes: true }),
    readdir(target, { withFileTypes: true }).catch(() => undefined),
  ]);
  if (!dstEntries) return true;
  const srcNames = srcEntries.map((e) => e.name).sort();
  const dstNames = dstEntries.map((e) => e.name).sort();
  if (srcNames.length !== dstNames.length || srcNames.some((n, i) => n !== dstNames[i])) {
    return true;
  }
  for (const entry of srcEntries) {
    const srcPath = join(source, entry.name);
    const dstPath = join(target, entry.name);
    if (entry.isDirectory()) {
      if (await directoriesDiffer(srcPath, dstPath)) return true;
    } else if (entry.isFile()) {
      const [srcBuf, dstBuf] = await Promise.all([
        readFile(srcPath),
        readFile(dstPath).catch(() => undefined),
      ]);
      if (!dstBuf || !srcBuf.equals(dstBuf)) return true;
    }
  }
  return false;
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; } catch { return false; }
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
