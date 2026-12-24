import { randomUUID } from "node:crypto";
import { open, mkdir, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { retryWindowsFileOperation } from "./windowsFileRetry.js";

export interface AtomicWriteOptions {
  readonly mode?: number;
}

export interface AtomicJsonOptions extends AtomicWriteOptions {
  readonly pretty?: boolean;
}

/** Write through a same-directory temporary file before replacing the target. */
export async function writeTextAtomic(
  filePath: string,
  text: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true });

  const temporaryPath = join(directory, `.vibeharness-${randomUUID()}.tmp`);
  let ownsTemporary = false;
  try {
    const handle = await retryWindowsFileOperation(() => open(temporaryPath, "wx", options.mode ?? 0o666));
    ownsTemporary = true;
    try {
      await handle.writeFile(text, "utf8");
      await handle.datasync();
    } finally {
      await handle.close();
    }

    await retryWindowsFileOperation(() => rename(temporaryPath, filePath));
    ownsTemporary = false;
  } catch (error) {
    if (ownsTemporary) await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

/** Write JSON using the same durability and replacement rules as text files. */
export async function writeJsonAtomic(
  filePath: string,
  value: unknown,
  options: AtomicJsonOptions = {},
): Promise<void> {
  const text = JSON.stringify(value, null, options.pretty ? 2 : undefined);
  if (text === undefined) throw new TypeError("Value cannot be serialized as JSON.");
  await writeTextAtomic(filePath, text, options);
}

/** Read JSON, returning undefined only when the file does not exist. */
export async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

function errorCode(error: unknown): string {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && typeof error.code === "string"
    ? error.code
    : "";
}
