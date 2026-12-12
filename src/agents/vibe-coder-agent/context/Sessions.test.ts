import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  branchPersistentSession,
  deletePersistentSession,
  readPersistentSessionTitle,
  writePersistentSessionTitle,
} from "./Sessions.js";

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
  await writePersistentSessionTitle(directory, sessionId, "Temporary title");

  expect(await deletePersistentSession(directory, sessionId)).toBe(true);
  expect(await deletePersistentSession(directory, sessionId)).toBe(false);
  expect(await readPersistentSessionTitle(directory, sessionId)).toBeUndefined();
  expect((await readdir(directory)).sort()).toEqual([fileName(otherSessionId)]);
});

test("branches a persistent session into an independent history copy", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-branch-"));
  temporaryDirectories.push(directory);
  const source = {
    id: "source-session",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:01:00.000Z"),
    messages: [
      { role: "user" as const, content: "Implement a parser." },
      { role: "assistant" as const, content: "I will inspect the current format." },
    ],
  };
  await writePersistentSessionTitle(directory, source.id, "Parser implementation");

  const branch = await branchPersistentSession(directory, source);

  expect(branch.id).not.toBe(source.id);
  expect(branch.messages).toEqual(source.messages);
  expect(branch.createdAt.getTime()).toBeGreaterThan(source.createdAt.getTime());
  expect(await readPersistentSessionTitle(directory, branch.id)).toBe("Parser implementation（分支）");
  expect(await readdir(directory)).toHaveLength(3);
});
