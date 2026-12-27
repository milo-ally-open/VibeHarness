import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type {
  DiscoveredExtension,
  ExtensionManifest,
  ExtensionRoot,
  ExtensionSource,
} from "./extensionTypes.js";
import { discoverAgentMarketplace } from "./agentMarketplace.js";

const manifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i),
  name: z.string().trim().min(1).max(120),
  version: z.string().trim().min(1).max(80),
  apiVersion: z.literal(1),
  permissions: z.array(z.enum([
    "tools",
    "tool-hooks",
    "commands",
    "storage",
    "lifecycle-hooks",
    "browser",
    "computer-use",
  ]))
    .min(1)
    .refine((permissions) => new Set(permissions).size === permissions.length),
  main: z.string().min(1).optional(),
}).strict();
const entryExtensions = new Set([".ts", ".mts", ".js", ".mjs", ".cjs"]);

export async function discoverExtensions(
  roots: readonly ExtensionRoot[],
): Promise<{ extensions: DiscoveredExtension[]; errors: string[] }> {
  const extensions: DiscoveredExtension[] = [];
  const errors: string[] = [];
  const claimed = new Set<string>();

  for (const root of roots) {
    if (root.agentMarketplace) {
      const result = await discoverAgentMarketplace(root.path, root.source);
      errors.push(...result.errors);
      for (const extension of result.extensions) {
        if (claimed.has(extension.manifest.id)) {
          errors.push(`${extension.path}: duplicate extension '${extension.manifest.id}' is shadowed.`);
          continue;
        }
        claimed.add(extension.manifest.id);
        extensions.push(extension);
      }
      continue;
    }
    const canonicalRoot = await realpath(root.path).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      errors.push(`${root.path}: ${errorMessage(error)}`);
      return undefined;
    });
    if (!canonicalRoot) continue;
    const entries = await readdir(canonicalRoot, { withFileTypes: true }).catch((error: unknown) => {
      if (isMissing(error)) return [];
      errors.push(`${root.path}: ${errorMessage(error)}`);
      return [];
    });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const directory = join(canonicalRoot, entry.name);
      if (entry.isSymbolicLink()) {
        errors.push(`${directory}: extension entries must be real directories.`);
        continue;
      }
      if (!entry.isDirectory()) continue;
      try {
        const extension = await readExtension(canonicalRoot, directory, root.source);
        if (claimed.has(extension.manifest.id)) {
          errors.push(`${directory}: duplicate extension '${extension.manifest.id}' is shadowed.`);
          continue;
        }
        claimed.add(extension.manifest.id);
        extensions.push(extension);
      } catch (error) {
        errors.push(`${directory}: ${errorMessage(error)}`);
      }
    }
  }

  return { extensions, errors };
}

async function readExtension(
  root: string,
  directory: string,
  source: ExtensionSource,
): Promise<DiscoveredExtension> {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error("extension entries must be real directories.");
  }

  const canonicalDirectory = await realpath(directory);
  if (!isWithin(root, canonicalDirectory)) {
    throw new Error("extension directory resolves outside its configured root.");
  }
  const manifestPath = join(canonicalDirectory, "plugin.json");
  const manifestInfo = await lstat(manifestPath);
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) {
    throw new Error("extension manifest must be a regular file.");
  }
  const canonicalManifest = await realpath(manifestPath);
  if (!isWithin(canonicalDirectory, canonicalManifest)) {
    throw new Error("extension manifest resolves outside its directory.");
  }
  const parsed: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  const manifest = manifestSchema.parse(parsed) as ExtensionManifest;
  if (manifest.id !== entryBasename(directory)) {
    throw new Error("manifest id must match the extension directory name.");
  }

  if (!manifest.main) {
    const mcpPath = join(canonicalDirectory, "mcp.json");
    const mcpInfo = await lstat(mcpPath).catch(() => undefined);
    const defaultEntry = join(canonicalDirectory, "index.ts");
    const defaultInfo = await lstat(defaultEntry).catch(() => undefined);
    if (mcpInfo?.isFile() && !mcpInfo.isSymbolicLink() && !defaultInfo) {
      return { manifest, source, path: canonicalDirectory };
    }
  }

  const entry = resolve(canonicalDirectory, manifest.main ?? "index.ts");
  if (!isWithin(canonicalDirectory, entry) || !entryExtensions.has(extname(entry).toLowerCase())) {
    throw new Error("manifest main must name a supported file inside the extension directory.");
  }
  const entryInfo = await lstat(entry);
  if (!entryInfo.isFile() || entryInfo.isSymbolicLink()) {
    throw new Error("extension entry must be a regular file.");
  }
  const canonicalEntry = await realpath(entry);
  if (!isWithin(canonicalDirectory, canonicalEntry)) {
    throw new Error("extension entry resolves outside its directory.");
  }

  return { manifest, source, path: canonicalDirectory, entry: canonicalEntry };
}

function isWithin(parent: string, child: string): boolean {
  const relativePath = relative(parent, child);
  return relativePath === ""
    || (!isAbsolute(relativePath)
      && relativePath !== ".."
      && !relativePath.startsWith(`..${sep}`));
}

function entryBasename(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
