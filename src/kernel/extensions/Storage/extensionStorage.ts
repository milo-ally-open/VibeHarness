import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export interface ExtensionStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

type StorageData = Record<string, unknown>;

/** Create a persistent JSON key-value store isolated to one extension id. */
export function createExtensionStorage(
  storageRoot: string,
  extensionId: string,
): ExtensionStorage {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(extensionId)) {
    throw new TypeError("Extension storage requires a valid extension id.");
  }

  const root = resolve(storageRoot);
  const file = join(root, `${extensionId}.json`);
  let queue = Promise.resolve();

  const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = queue.then(operation);
    queue = result.then(() => undefined, () => undefined);
    return result;
  };

  return {
    async get<T>(key: string): Promise<T | undefined> {
      validateKey(key);
      return exclusive(async () => {
        const data = await readData(root, file);
        return data[key] as T | undefined;
      });
    },
    async set(key, value) {
      validateKey(key);
      return exclusive(async () => {
        const serializedValue = JSON.stringify(value);
        if (serializedValue === undefined) {
          throw new TypeError("Extension storage values must be JSON serializable.");
        }
        if (serializedValue.length > 1_000_000) {
          throw new RangeError("Extension storage values cannot exceed 1 MB.");
        }
        const data = await readData(root, file);
        data[key] = JSON.parse(serializedValue) as unknown;
        await writeData(root, file, data);
      });
    },
    async delete(key) {
      validateKey(key);
      return exclusive(async () => {
        const data = await readData(root, file);
        if (!(key in data)) return;
        delete data[key];
        await writeData(root, file, data);
      });
    },
  };
}

async function readData(root: string, file: string): Promise<StorageData> {
  await ensureStorageDirectory(root);
  const info = await lstat(file).catch((error: unknown) => {
    if (isMissing(error)) return undefined;
    throw error;
  });
  if (!info) return {};
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error("Extension storage files must be regular files.");
  }

  const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!isRecord(parsed)) throw new Error("Extension storage has an invalid shape.");
  return parsed;
}

async function writeData(root: string, file: string, data: StorageData): Promise<void> {
  await ensureStorageDirectory(root);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function ensureStorageDirectory(root: string): Promise<void> {
  await mkdir(root, { recursive: true });
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error("Extension storage root must be a regular directory.");
  }
}

function validateKey(key: string): void {
  if (typeof key !== "string" || !key.trim() || key.length > 200) {
    throw new TypeError("Extension storage keys must be non-empty strings up to 200 characters.");
  }
}

function isRecord(value: unknown): value is StorageData {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && error.code === "ENOENT";
}
