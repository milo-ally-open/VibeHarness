import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** Resolve declared Codex component paths without allowing a plugin to escape its root. */
export async function pluginComponentPaths(root: string): Promise<{
  readonly skills: readonly string[]; readonly mcp: readonly string[];
}> {
  const canonical = await realpath(root).catch(() => undefined);
  if (!canonical) return { skills: [], mcp: [] };
  let manifest: Record<string, unknown> = {};
  for (const name of ["plugin.json", ".codex-plugin/plugin.json"]) {
    try {
      const path = resolve(canonical, name);
      const actual = await realpath(path);
      const rel = relative(canonical, actual);
      if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
      const value: unknown = JSON.parse(await readFile(actual, "utf8"));
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        manifest = value as Record<string, unknown>;
        break;
      }
    } catch {}
  }
  const paths = async (value: unknown, defaults: string[], directory: boolean) => {
    const candidates = typeof value === "string" ? [value]
      : Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : defaults;
    const result: string[] = [];
    for (const candidate of candidates) {
      if (!candidate.startsWith("./") || candidate.split(/[\\/]/).includes("..")) continue;
      try {
        const requested = resolve(canonical, candidate);
        const info = await lstat(requested);
        const actual = await realpath(requested);
        const rel = relative(canonical, actual);
        if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())
          || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
        result.push(actual);
      } catch {}
    }
    return result;
  };
  return {
    skills: await paths(manifest.skills, ["./skills"], true),
    mcp: await paths(manifest.mcpServers, ["./mcp.json", "./.mcp.json"], false),
  };
}
