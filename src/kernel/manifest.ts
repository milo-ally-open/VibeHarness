import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDimensions = ["model", "tool", "context", "loop"] as const;

interface AgentPluginEntry {
  readonly name: string;
  readonly entry: string;
  readonly exportName?: string;
  readonly version?: string;
  readonly enabled?: boolean;
  readonly config?: unknown;
  readonly dependsOn?: readonly string[];
  readonly watch?: boolean;
}

export async function createRuntimeManifest(
  sourcePath: string,
  configOverrides: Readonly<Record<string, unknown>> = {},
): Promise<{
  readonly path: string;
  cleanup(): Promise<void>;
}> {
  const parsed: unknown = JSON.parse(await readFile(sourcePath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError("Agent manifest must be a JSON object.");
  }
  const manifest = parsed as Record<string, unknown>;
  if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
    throw new TypeError("Agent manifest requires name and version fields.");
  }

  const plugins: AgentPluginEntry[] = [];
  for (const dimension of agentDimensions) {
    const entries = manifest[dimension];
    if (!Array.isArray(entries)) {
      throw new TypeError(`Agent manifest dimension '${dimension}' must be an array.`);
    }
    for (const [index, entry] of entries.entries()) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new TypeError(`Plugin ${index} in '${dimension}' must be an object.`);
      }
      const plugin = entry as Record<string, unknown>;
      if (typeof plugin.name !== "string" || typeof plugin.entry !== "string") {
        throw new TypeError(`Plugin ${index} in '${dimension}' requires name and entry strings.`);
      }
      const override = configOverrides[plugin.name];
      plugins.push({
        ...plugin,
        ...(typeof override === "object" && override !== null && !Array.isArray(override)
          ? { config: { ...asRecord(plugin.config), ...override as Record<string, unknown> } }
          : {}),
      } as unknown as AgentPluginEntry);
    }
  }

  const runtimeDirectory = await mkdtemp(join(tmpdir(), "vibeharness-runtime-"));
  const runtimePath = join(runtimeDirectory, `manifest-${process.pid}-${randomUUID()}.json`);
  try {
    await writeFile(runtimePath, JSON.stringify({
      name: manifest.name,
      version: manifest.version,
      plugins,
    }, null, 2), { mode: 0o600 });
  } catch (error) {
    await rm(runtimeDirectory, { recursive: true, force: true });
    throw error;
  }

  return {
    path: runtimePath,
    async cleanup() {
      await rm(runtimeDirectory, { recursive: true, force: true });
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}
