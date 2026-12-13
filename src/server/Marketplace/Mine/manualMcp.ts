import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const idSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/i).refine((id) => !id.includes(".."));
const markerSchema = z.object({
  id: idSchema,
  scope: z.enum(["user", "workspace"]),
  addedAt: z.string().datetime(),
});

export type ManualMcpMarker = z.infer<typeof markerSchema>;

export async function readManualMcpMarker(
  markerDirectory: string,
  id: string,
): Promise<ManualMcpMarker | undefined> {
  if (!idSchema.safeParse(id).success) return undefined;
  const path = markerPath(markerDirectory, id);
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || info.isSymbolicLink()) return undefined;
  const raw = await readFile(path, "utf8").catch(() => undefined);
  if (!raw) return undefined;
  try {
    const parsed = markerSchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success && parsed.data.id === id ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export async function listManualMcpMarkers(markerDirectory: string): Promise<readonly ManualMcpMarker[]> {
  const names = await readdir(markerDirectory).catch(() => []);
  const markers = await Promise.all(names.flatMap((name) => {
    const match = /^manual-mcp-([a-z0-9][a-z0-9._-]{0,127})\.json$/i.exec(name);
    return match ? [readManualMcpMarker(markerDirectory, match[1]!)] : [];
  }));
  return markers.filter((marker): marker is ManualMcpMarker => marker !== undefined);
}

export async function writeManualMcpMarker(input: {
  readonly markerDirectory: string;
  readonly id: string;
  readonly scope: "user" | "workspace";
}): Promise<void> {
  const parsedId = idSchema.safeParse(input.id);
  if (!parsedId.success) throw new Error("MCP server id is invalid.");
  await mkdir(input.markerDirectory, { recursive: true });
  const target = markerPath(input.markerDirectory, parsedId.data);
  const existing = await readManualMcpMarker(input.markerDirectory, parsedId.data);
  const content = JSON.stringify({
    id: parsedId.data,
    scope: input.scope,
    addedAt: existing?.addedAt ?? new Date().toISOString(),
  }, null, 2) + "\n";
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function removeManualMcpMarker(input: {
  readonly markerDirectory: string;
  readonly id: string;
  readonly scope: "user" | "workspace";
}): Promise<boolean> {
  const marker = await readManualMcpMarker(input.markerDirectory, input.id);
  if (!marker || marker.scope !== input.scope) return false;
  await rm(markerPath(input.markerDirectory, input.id), { force: true });
  return true;
}

function markerPath(directory: string, id: string): string {
  return join(directory, `manual-mcp-${id}.json`);
}
