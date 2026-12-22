import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

export interface PersistedChildContext {
  readonly sessionId: string;
  readonly parentSessionId: string;
  readonly parentCallId?: string;
  readonly task: string;
  readonly roleId: string;
  readonly roleName: string;
  readonly laneId?: string;
  readonly instructions: string;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly maxIterations?: number;
  readonly maxTokens?: number | null;
  readonly maxToolCalls?: number | null;
  readonly deadlineMs?: number | null;
  readonly depth: number;
  readonly tools?: readonly string[];
  readonly runs: readonly PersistedChildRun[];
  readonly createdAt: string;
}

export interface PersistedChildRun {
  readonly runId: string;
  readonly task: string;
  readonly startedAt: string;
  readonly status: "running" | "completed" | "failed" | "aborted" | "interrupted";
  readonly background: boolean;
  readonly endedAt?: string;
  readonly durationMs?: number;
  readonly summary?: string;
  readonly error?: string;
  readonly toolCalls: number;
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number };
  readonly childResult?: {
    readonly valid: boolean;
    readonly summary: string;
    readonly invalidReason?: string;
    readonly findings: readonly { readonly severity: string }[];
  };
}

const childRunSchema = z.object({
  runId: z.string().min(1).max(200),
  task: z.string().max(Number.MAX_SAFE_INTEGER),
  startedAt: z.string().datetime(),
  status: z.enum(["running", "completed", "failed", "aborted", "interrupted"]),
  background: z.boolean().default(false),
  endedAt: z.string().datetime().optional(),
  durationMs: z.number().finite().nonnegative().max(86_400_000).optional(),
  summary: z.string().max(1_200).optional(),
  error: z.string().max(1_000).optional(),
  toolCalls: z.number().int().nonnegative().max(100_000),
  usage: z.object({
    inputTokens: z.number().finite().nonnegative(),
    outputTokens: z.number().finite().nonnegative(),
  }).strict().optional(),
  childResult: z.object({
    valid: z.boolean(),
    summary: z.string().max(600),
    invalidReason: z.string().max(200).optional(),
    findings: z.array(z.object({ severity: z.string().max(20) }).strict()).max(20),
  }).strict().optional(),
}).strict();

const childContextSchema = z.object({
  sessionId: z.string().min(1).max(500),
  parentSessionId: z.string().min(1).max(500),
  parentCallId: z.string().min(1).max(200).optional(),
  task: z.string().max(Number.MAX_SAFE_INTEGER).default(""),
  roleId: z.string().min(1).max(100),
  roleName: z.string().min(1).max(200),
  laneId: z.string().min(1).max(100).optional(),
  instructions: z.string().min(1).max(20_000),
  model: z.string().min(1).max(300).optional(),
  reasoningEffort: z.string().max(50).optional(),
  maxIterations: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  maxTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  maxToolCalls: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  deadlineMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  depth: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  tools: z.array(z.string().min(1).max(100)).max(200).optional(),
  runs: z.array(childRunSchema).max(20).default([]),
  createdAt: z.string().datetime(),
}).strict();

const MAX_CHILD_CONTEXTS = 2_000;
const MAX_CONTEXT_BYTES = 256_000;
const MAX_CHILD_RUNS = 5;
type NewChildRun = Pick<PersistedChildRun, "runId" | "task" | "startedAt">
  & Partial<Pick<PersistedChildRun, "background">>;

export async function writeChildContext(
  directory: string,
  context: Omit<PersistedChildContext, "createdAt" | "runs">,
): Promise<PersistedChildContext> {
  const record = childContextSchema.parse({
    ...context,
    runs: [],
    createdAt: new Date().toISOString(),
  });
  await persistRecord(directory, record);
  return normalizeContext(record);
}

export async function startChildRun(
  directory: string,
  sessionId: string,
  run: NewChildRun,
): Promise<void> {
  const context = await readChildContext(directory, sessionId);
  if (!context) throw new Error("Child role context is unavailable for run history.");
  const updated = childContextSchema.parse({
    ...context,
    runs: [
      ...context.runs,
      {
        ...run,
        task: run.task.slice(0, 1_200),
        background: run.background ?? false,
        status: "running",
        toolCalls: 0,
      },
    ].slice(-MAX_CHILD_RUNS),
  });
  await persistRecord(directory, updated);
}

export async function finishChildRun(
  directory: string,
  sessionId: string,
  runId: string,
  update: Omit<PersistedChildRun, "runId" | "startedAt" | "task" | "background">
    & Partial<Pick<PersistedChildRun, "background">>,
): Promise<void> {
  const context = await readChildContext(directory, sessionId);
  if (!context) throw new Error("Child role context is unavailable for run history.");
  const runs = context.runs.map((run) => run.runId === runId
    ? childRunSchema.parse({ ...run, ...update, runId, task: run.task, startedAt: run.startedAt })
    : run);
  await persistRecord(directory, childContextSchema.parse({ ...context, runs }));
}

export async function recoverInterruptedChildRuns(
  directory: string,
): Promise<readonly PersistedChildContext[]> {
  const contexts = await readChildContexts(directory);
  const recovered: PersistedChildContext[] = [];
  for (const context of contexts) {
    const now = new Date();
    const runs = context.runs.map((run) => run.status === "running"
      ? {
          ...run,
          status: "interrupted" as const,
          endedAt: now.toISOString(),
          durationMs: Math.max(0, now.getTime() - Date.parse(run.startedAt)),
          summary: run.summary ?? "子 Agent 在应用关闭时中断。",
        }
      : run);
    const changed = runs.some((run, index) => run.status !== context.runs[index]?.status);
    if (changed) {
      const updated = childContextSchema.parse({ ...context, runs });
      await persistRecord(directory, updated);
      recovered.push(normalizeContext(updated));
    } else {
      recovered.push(context);
    }
  }
  return recovered;
}

async function persistRecord(
  directory: string,
  record: z.infer<typeof childContextSchema>,
): Promise<void> {
  const target = contextPath(directory, record.sessionId);
  const content = JSON.stringify(record);
  if (Buffer.byteLength(content, "utf8") > MAX_CONTEXT_BYTES) {
    throw new Error("Child context exceeds the persistent record size limit.");
  }
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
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
  const runs: PersistedChildRun[] = value.runs.map((run) => ({
    runId: run.runId,
    task: run.task,
    startedAt: run.startedAt,
    status: run.status,
    background: run.background,
    ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
    ...(run.durationMs === undefined ? {} : { durationMs: run.durationMs }),
    ...(run.summary === undefined ? {} : { summary: run.summary }),
    ...(run.error === undefined ? {} : { error: run.error }),
    toolCalls: run.toolCalls,
    ...(run.usage === undefined ? {} : { usage: { ...run.usage } }),
    ...(run.childResult === undefined ? {} : {
      childResult: {
        valid: run.childResult.valid,
        summary: run.childResult.summary,
        ...(run.childResult.invalidReason === undefined
          ? {}
          : { invalidReason: run.childResult.invalidReason }),
        findings: run.childResult.findings.map(({ severity }) => ({ severity })),
      },
    }),
  }));
  return {
    sessionId: value.sessionId,
    parentSessionId: value.parentSessionId,
    ...(value.parentCallId === undefined ? {} : { parentCallId: value.parentCallId }),
    task: value.task,
    roleId: value.roleId,
    roleName: value.roleName,
    ...(value.laneId === undefined ? {} : { laneId: value.laneId }),
    instructions: value.instructions,
    ...(value.model === undefined ? {} : { model: value.model }),
    ...(value.reasoningEffort === undefined ? {} : { reasoningEffort: value.reasoningEffort }),
    ...(value.maxIterations === undefined ? {} : { maxIterations: value.maxIterations }),
    ...(value.maxTokens === undefined ? {} : { maxTokens: value.maxTokens }),
    ...(value.maxToolCalls === undefined ? {} : { maxToolCalls: value.maxToolCalls }),
    ...(value.deadlineMs === undefined ? {} : { deadlineMs: value.deadlineMs }),
    depth: value.depth,
    ...(value.tools === undefined ? {} : { tools: value.tools }),
    runs,
    createdAt: value.createdAt,
  };
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === "ENOENT";
}
