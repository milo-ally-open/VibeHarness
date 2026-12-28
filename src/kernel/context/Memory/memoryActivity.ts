import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { writeJsonAtomic } from "../Persistence/persistence.js";
import { isValidMemoryName, type MemoryScope } from "./memory.js";

const ACTIVITY_VERSION = 1;
export const MAX_MEMORY_ACTIVITY_ITEMS = 100;

export interface MemoryActivityItem {
  readonly at: string;
  readonly scope: MemoryScope;
  readonly name: string;
  readonly action: "written" | "updated";
}

interface MemoryActivityDocument {
  readonly version: typeof ACTIVITY_VERSION;
  readonly items: readonly MemoryActivityItem[];
}

const writesByWorkspace = new Map<string, Promise<void>>();

export function memoryActivityPath(workspaceRoot: string): string {
  return join(resolve(workspaceRoot), ".vibeharness", "memory", "activity.json");
}

export async function readMemoryActivity(workspaceRoot: string): Promise<readonly MemoryActivityItem[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(memoryActivityPath(workspaceRoot), "utf8"));
    if (!isMemoryActivityEnvelope(parsed)) return [];
    return parsed.items.filter(isMemoryActivityItem).slice(0, MAX_MEMORY_ACTIVITY_ITEMS);
  } catch {
    return [];
  }
}

export async function appendMemoryActivity(
  workspaceRoot: string,
  item: MemoryActivityItem,
): Promise<void> {
  const root = resolve(workspaceRoot);
  const previous = writesByWorkspace.get(root) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => {
    const current = await readMemoryActivity(root);
    const items = [item, ...current].slice(0, MAX_MEMORY_ACTIVITY_ITEMS);
    const target = memoryActivityPath(root);
    await mkdir(dirname(target), { recursive: true });
    const document: MemoryActivityDocument = { version: ACTIVITY_VERSION, items };
    await writeJsonAtomic(target, document, { mode: 0o600 });
  });
  writesByWorkspace.set(root, next);
  try {
    await next;
  } finally {
    if (writesByWorkspace.get(root) === next) writesByWorkspace.delete(root);
  }
}

function isMemoryActivityEnvelope(value: unknown): value is {
  readonly version: typeof ACTIVITY_VERSION;
  readonly items: readonly unknown[];
} {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.version === ACTIVITY_VERSION
    && Array.isArray(record.items);
}

function isMemoryActivityItem(value: unknown): value is MemoryActivityItem {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.at === "string"
    && Number.isFinite(Date.parse(record.at))
    && (record.scope === "user" || record.scope === "project")
    && typeof record.name === "string"
    && isValidMemoryName(record.name)
    && (record.action === "written" || record.action === "updated");
}
