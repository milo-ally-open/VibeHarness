import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DiscoveredExtension, ExtensionSource } from "./extensionTypes.js";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function readInside(root: string, path: string): Promise<unknown> {
  const info = await lstat(path);
  const canonical = await realpath(path);
  if (!info.isFile() || info.isSymbolicLink() || !inside(root, canonical)) {
    throw new Error("Manifest must be a regular file inside its root.");
  }
  return JSON.parse(await readFile(canonical, "utf8"));
}

/** Discover local Codex marketplace entries without executing plugin code. */
export async function discoverAgentMarketplace(root: string, source: ExtensionSource): Promise<{
  extensions: DiscoveredExtension[]; errors: string[];
}> {
  const extensions: DiscoveredExtension[] = [];
  const errors: string[] = [];
  const marketplace = join(root, ".agents", "plugins", "marketplace.json");
  let canonicalRoot: string;
  let data: unknown;
  try {
    canonicalRoot = await realpath(root);
    data = await readInside(canonicalRoot, marketplace);
  } catch (error) {
    if (!(typeof error === "object" && error && "code" in error && error.code === "ENOENT")) {
      errors.push(`${marketplace}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { extensions, errors };
  }
  if (!record(data) || !Array.isArray(data.plugins)) {
    return { extensions, errors: [`${marketplace}: expected a plugins array.`] };
  }
  for (const entry of data.plugins) {
    if (!record(entry) || typeof entry.name !== "string"
      || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(entry.name)) continue;
    if (record(entry.policy) && entry.policy.installation === "NOT_AVAILABLE") continue;
    const location = typeof entry.source === "string" ? entry.source
      : record(entry.source) && entry.source.source === "local" ? entry.source.path : undefined;
    if (typeof location !== "string" || !location.startsWith("./")
      || location.split(/[\\/]/).includes("..")) continue;
    try {
      const requested = resolve(canonicalRoot, location);
      const info = await lstat(requested);
      const directory = await realpath(requested);
      if (!info.isDirectory() || info.isSymbolicLink() || !inside(canonicalRoot, directory)) {
        throw new Error("Plugin directory escapes the marketplace root.");
      }
      const portable = join(directory, "plugin.json");
      const codex = join(directory, ".codex-plugin", "plugin.json");
      const manifestPath = await lstat(portable).then(() => portable, () => codex);
      const manifest = await readInside(directory, manifestPath);
      if (!record(manifest) || typeof manifest.name !== "string") throw new Error("Invalid plugin manifest.");
      extensions.push({
        path: directory, source,
        manifest: {
          id: entry.name, name: manifest.name,
          version: typeof manifest.version === "string" ? manifest.version : "0.0.0",
          apiVersion: 1, permissions: [],
        },
      });
    } catch (error) {
      errors.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { extensions, errors };
}
