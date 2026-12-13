import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const MAX_PARTIAL_RESPONSE_CHARS = 64_000;

export interface PartialResponseCheckpoint {
  readonly runId: string;
  readonly iteration: number;
  readonly content: string;
  readonly reasoning?: string;
  readonly updatedAt: string;
}

function checkpointPath(directory: string, sessionId: string): string {
  const key = createHash("sha256").update(sessionId).digest("hex");
  return join(directory, `${key}.turns.jsonl.response.partial`);
}

export async function writePartialResponse(
  directory: string,
  sessionId: string,
  input: Pick<PartialResponseCheckpoint, "runId" | "iteration" | "content" | "reasoning">,
): Promise<void> {
  if (!input.runId.trim() || input.runId.length > 200) {
    throw new Error("A run id between 1 and 200 characters is required.");
  }
  if (!Number.isSafeInteger(input.iteration) || input.iteration < 1) {
    throw new Error("A positive iteration number is required.");
  }

  const path = checkpointPath(directory, sessionId);
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  const checkpoint: PartialResponseCheckpoint = {
    runId: input.runId,
    iteration: input.iteration,
    content: input.content.slice(0, MAX_PARTIAL_RESPONSE_CHARS),
    ...(input.reasoning === undefined
      ? {}
      : { reasoning: input.reasoning.slice(0, MAX_PARTIAL_RESPONSE_CHARS) }),
    updatedAt: new Date().toISOString(),
  };

  await mkdir(directory, { recursive: true });
  try {
    await writeFile(temporaryPath, JSON.stringify(checkpoint), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, path);
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
  }
}

export async function readPartialResponse(
  directory: string,
  sessionId: string,
): Promise<PartialResponseCheckpoint | undefined> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(checkpointPath(directory, sessionId), "utf8"));
  } catch (error) {
    if (isMissingFile(error) || error instanceof SyntaxError) return undefined;
    throw error;
  }

  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.runId !== "string" || !record.runId || record.runId.length > 200
    || !Number.isSafeInteger(record.iteration) || (record.iteration as number) < 1
    || typeof record.content !== "string"
    || record.content.length > MAX_PARTIAL_RESPONSE_CHARS
    || (record.reasoning !== undefined
      && (typeof record.reasoning !== "string"
        || record.reasoning.length > MAX_PARTIAL_RESPONSE_CHARS))
    || typeof record.updatedAt !== "string" || !Number.isFinite(Date.parse(record.updatedAt))) {
    return undefined;
  }

  return {
    runId: record.runId,
    iteration: record.iteration as number,
    content: record.content,
    ...(typeof record.reasoning === "string" ? { reasoning: record.reasoning } : {}),
    updatedAt: record.updatedAt,
  };
}

export async function clearPartialResponse(
  directory: string,
  sessionId: string,
): Promise<void> {
  await unlink(checkpointPath(directory, sessionId)).catch((error: unknown) => {
    if (!isMissingFile(error)) throw error;
  });
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === "ENOENT";
}
