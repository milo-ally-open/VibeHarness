import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

export interface PersistedChildContext {
  readonly sessionId: string;
  readonly parentSessionId: string;
  readonly roleId: string;
  readonly roleName: string;
  readonly laneId?: string;
  readonly instructions: string;
  readonly maxTokens: number;
  readonly maxToolCalls: number;
  readonly depth: number;
  readonly tools?: readonly string[];
  readonly createdAt: string;
}

const childContextSchema = z.object({
  sessionId: z.string().min(1).max(500),
  parentSessionId: z.string().min(1).max(500),
  roleId: z.string().min(1).max(100),
  roleName: z.string().min(1).max(200),
  laneId: z.string().min(1).max(100).optional(),
  instructions: z.string().min(1).max(20_000),
  maxTokens: z.number().int().positive().max(10_000_000),
  maxToolCalls: z.number().int().positive().max(100_000),
  depth: z.number().int().nonnegative().max(100),
  tools: z.array(z.string().min(1).max(100)).max(200).optional(),
  createdAt: z.string().datetime(),
}).strict();

const MAX_CHILD_CONTEXTS = 2_000;
const MAX_CONTEXT_BYTES = 64_000;

export async function writeChildContext(
  directory: string,
  context: Omit<PersistedChildContext, "createdAt">,
): Promise<PersistedChildContext> {
  const record = childContextSchema.parse({
    ...context,
    createdAt: new Date().toISOString(),
  });
  const target = contextPath(directory, context.sessionId);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(record), {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
  return normalizeContext(record);
}

export async function readChildContext(
  directory: string,
  sessionId: string,
): Promise<PersistedChildContext | undefined> {
  const target = contextPath(directory, sessionId);
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.size > MAX_CONTEXT_BYTES) return undefined;
    const parsed: unknown = JSON.parse(await readFile(target, "utf8"));
    const result = childContextSchema.safeParse(parsed);
    if (!result.success || result.data.sessionId !== sessionId) return undefined;
    return normalizeContext(result.data);
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export async function readChildContexts(
  directory: string,
): Promise<readonly PersistedChildContext[]> {
  let entries: string[];
  try {
    entries = await readdir(resolve(directory));
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
  const files = entries.filter((entry) => /^[a-f0-9]{64}\.subagent\.json$/.test(entry));
  const contexts: PersistedChildContext[] = [];
  for (const file of files) {
    if (contexts.length >= MAX_CHILD_CONTEXTS) break;
    const target = join(resolve(directory), file);
    try {
      const info = await lstat(target);
      if (!info.isFile() || info.size > MAX_CONTEXT_BYTES) continue;
      const parsed: unknown = JSON.parse(await readFile(target, "utf8"));
      const result = childContextSchema.safeParse(parsed);
      if (!result.success || contextPath(directory, result.data.sessionId) !== target) continue;
      contexts.push(normalizeContext(result.data));
    } catch {
      // Invalid, stale, or unreadable records are not authority to resume a child.
    }
  }
  return contexts.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export async function deleteChildContext(
  directory: string,
  sessionId: string,
): Promise<void> {
  await unlink(contextPath(directory, sessionId)).catch((error: unknown) => {
    if (!isMissingFile(error)) throw error;
  });
}

function contextPath(directory: string, sessionId: string): string {
  const key = createHash("sha256").update(sessionId).digest("hex");
  return join(resolve(directory), `${key}.subagent.json`);
}

function normalizeContext(
  value: z.infer<typeof childContextSchema>,
): PersistedChildContext {
  return {
    sessionId: value.sessionId,
    parentSessionId: value.parentSessionId,
    roleId: value.roleId,
    roleName: value.roleName,
    ...(value.laneId === undefined ? {} : { laneId: value.laneId }),
    instructions: value.instructions,
    maxTokens: value.maxTokens,
    maxToolCalls: value.maxToolCalls,
    depth: value.depth,
    ...(value.tools === undefined ? {} : { tools: value.tools }),
    createdAt: value.createdAt,
  };
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === "ENOENT";
}
