import { randomUUID } from "node:crypto";
import { open, mkdir, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

const WINDOWS_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const WINDOWS_RENAME_RETRIES = 5;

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

  const temporaryPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    const handle = await open(temporaryPath, "wx", options.mode ?? 0o666);
    try {
      await handle.writeFile(text, "utf8");
      await handle.datasync();
    } finally {
      await handle.close();
    }

    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temporaryPath, filePath);
        return;
      } catch (error) {
        const code = errorCode(error);
        if (process.platform !== "win32"
          || !WINDOWS_RENAME_CODES.has(code)
          || attempt >= WINDOWS_RENAME_RETRIES) {
          throw error;
        }
        await delay(20 * (attempt + 1));
      }
    }
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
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

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
