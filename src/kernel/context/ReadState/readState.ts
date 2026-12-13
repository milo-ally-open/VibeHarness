import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

type FileState = {
  readonly hash: string;
};

const states = new Map<string, FileState>();

function hashText(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

async function currentHash(file: string): Promise<string | undefined> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return hash.digest("hex");
  } catch {
    return undefined;
  }
}

export async function recordRead(file: string, contentHash?: string): Promise<void> {
  const hash = contentHash ?? await currentHash(file);
  if (hash !== undefined) states.set(file, { hash });
}

export async function recordWrite(file: string, content?: string): Promise<void> {
  const hash = content === undefined ? await currentHash(file) : hashText(content);
  if (hash === undefined) states.delete(file);
  else states.set(file, { hash });
}

export async function changedSinceRead(file: string, content?: string): Promise<boolean> {
  const previous = states.get(file);
  if (!previous) return false;
  const hash = content === undefined ? await currentHash(file) : hashText(content);
  return hash !== previous.hash;
}

export function recordedReadVersion(file: string): string | undefined {
  return states.get(file)?.hash;
}

export async function matchesReadVersion(file: string, expected: string): Promise<boolean> {
  return await currentHash(file) === expected;
}

export function forgetRead(file: string): void {
  states.delete(file);
}
