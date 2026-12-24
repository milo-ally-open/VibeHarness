import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import {
  closeWorkspaceIndexDb,
  deleteIndexedSession,
  getIndexedSession,
  listIndexedSessionSummaries,
  queryIndexedSessionIdsByFts,
  replaceSessionFtsDocuments,
  upsertIndexedSession,
} from "./sqliteIndex.js";

const dirs: string[] = [];

afterEach(async () => {
  closeWorkspaceIndexDb();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("sqliteIndex stores WAL session metadata, orders summaries, and searches via FTS5", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vh-sqlite-idx-"));
  dirs.push(dir);

  upsertIndexedSession(dir, {
    id: "s1",
    title: "Browser Automation",
    preview: "open github",
    mode: "default",
    model: "gpt-5",
    createdAt: 1000,
    updatedAt: 2000,
    indexedMtime: 2000,
  });
  upsertIndexedSession(dir, {
    id: "s2",
    title: "SQLite WAL",
    preview: "design schema",
    mode: "plan",
    createdAt: 1500,
    updatedAt: 3000,
    indexedMtime: 3000,
  });
  upsertIndexedSession(dir, {
    id: "subagent-1",
    title: "Child",
    isSubagent: true,
    createdAt: 1600,
    updatedAt: 4000,
  });

  const summaries = listIndexedSessionSummaries(dir, 10);
  expect(summaries.map((s) => s.id)).toEqual(["s2", "s1"]);

  const s1 = getIndexedSession(dir, "s1");
  expect(s1?.model).toBe("gpt-5");
  expect(s1?.mode).toBe("default");

  replaceSessionFtsDocuments(dir, "s1", "Browser Automation", [
    { messageIndex: 0, role: "user", text: "Please open github and take a snapshot" },
  ]);
  replaceSessionFtsDocuments(dir, "s2", "SQLite WAL", [
    { messageIndex: 0, role: "user", text: "Add FTS5 index for fast search" },
  ]);

  expect(queryIndexedSessionIdsByFts(dir, "snapshot", 10)).toEqual(["s1"]);
  expect(queryIndexedSessionIdsByFts(dir, "FTS5", 10)).toEqual(["s2"]);

  deleteIndexedSession(dir, "s1");
  expect(getIndexedSession(dir, "s1")).toBeUndefined();
  expect(queryIndexedSessionIdsByFts(dir, "snapshot", 10)).toEqual([]);
});
