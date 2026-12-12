import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  branchPersistentSession,
  deletePersistentSession,
  readPersistentSessionTitle,
  searchPersistentSessions,
  writePersistentSessionTitle,
} from "./sessions.js";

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

test("searches saved message history and returns safe excerpts with message positions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-session-search-"));
  temporaryDirectories.push(directory);
  const session = {
    id: "searchable-session",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:03:00.000Z"),
    messages: [
      { role: "user" as const, content: "Please improve the calculator." },
      { role: "assistant" as const, content: "I will inspect its tests." },
      { role: "tool" as const, name: "read", content: "calculator.test.ts" },
    ],
  };
  const fileName = `${createHash("sha256").update(session.id).digest("hex")}.json`;
  await writeFile(join(directory, fileName), JSON.stringify(session));
  await writePersistentSessionTitle(directory, session.id, "Calculator improvements");

  const hits = await searchPersistentSessions(directory, "CALCULATOR");

  expect(hits).toHaveLength(2);
  expect(hits.find((hit) => !hit.titleMatch)).toMatchObject({
    sessionId: session.id,
    title: "Calculator improvements",
    messageIndex: 0,
    role: "user",
    snippet: "Please improve the calculator.",
    matchStart: 19,
    matchEnd: 29,
    prefix: false,
    suffix: false,
    titleMatch: false,
  });

  const titleHits = await searchPersistentSessions(directory, "calculator improvements");
  expect(titleHits).toHaveLength(1);
  expect(titleHits[0]).toMatchObject({
    sessionId: session.id,
    messageIndex: null,
    snippet: "Calculator improvements",
    titleMatch: true,
  });
});
