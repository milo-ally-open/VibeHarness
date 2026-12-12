import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deletePersistentSession } from "./Sessions.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("deletes only the requested persistent session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-sessions-"));
  temporaryDirectories.push(directory);
  const sessionId = "session-to-delete";
  const otherSessionId = "keep-this-session";
  const fileName = (id: string) => `${createHash("sha256").update(id).digest("hex")}.json`;
  await writeFile(join(directory, fileName(sessionId)), "{}");
  await writeFile(join(directory, fileName(otherSessionId)), "{}");

  expect(await deletePersistentSession(directory, sessionId)).toBe(true);
  expect(await deletePersistentSession(directory, sessionId)).toBe(false);
  expect(await readdir(directory)).toEqual([fileName(otherSessionId)]);
});
