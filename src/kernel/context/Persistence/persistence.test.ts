import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { readJsonFile, writeJsonAtomic, writeTextAtomic } from "./persistence.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-persistence-"));
  directories.push(directory);
  return directory;
}

describe("Agent atomic persistence", () => {
  test("writes text through a same-directory temporary and replaces existing content", async () => {
    const directory = await temporaryDirectory();
    const target = join(directory, "nested", "state.txt");
    await writeTextAtomic(target, "first version");
    await writeTextAtomic(target, "second version");

    expect(await readFile(target, "utf8")).toBe("second version");
    expect(await readdir(join(directory, "nested"))).toEqual(["state.txt"]);
  });

  test("writes JSON with optional formatting and file mode", async () => {
    const directory = await temporaryDirectory();
    const target = join(directory, "state.json");
    await writeJsonAtomic(target, { count: 2 }, { pretty: true, mode: 0o600 });

    expect(await readFile(target, "utf8")).toBe('{\n  "count": 2\n}');
    if (process.platform !== "win32") {
      expect((await stat(target)).mode & 0o777).toBe(0o600);
    }
    expect(await readJsonFile<{ count: number }>(target)).toEqual({ count: 2 });
  });

  test("returns undefined only for a missing JSON file and rejects malformed content", async () => {
    const directory = await temporaryDirectory();
    const target = join(directory, "state.json");
    expect(await readJsonFile(target)).toBeUndefined();
    await writeFile(target, "{broken", "utf8");

    await expect(readJsonFile(target)).rejects.toThrow();
  });

  test("rejects values that JSON cannot serialize", async () => {
    const directory = await temporaryDirectory();

    await expect(writeJsonAtomic(join(directory, "state.json"), undefined))
      .rejects.toThrow("Value cannot be serialized as JSON.");
    expect(await readdir(directory)).toEqual([]);
  });

  test("removes the temporary file when replacement fails", async () => {
    const directory = await temporaryDirectory();
    const target = join(directory, "target");
    await mkdir(target);

    await expect(writeTextAtomic(target, "cannot replace directory")).rejects.toThrow();
    expect(await readdir(directory)).toEqual(["target"]);
  });
});
