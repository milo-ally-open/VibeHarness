import { describe, expect, test } from "bun:test";
import {
  buildOptimisticSessionPlaceholder,
  createSessionDetailCache,
  sessionCacheKey,
  sessionDetailChanged,
  type SessionSnapshotSummary,
} from "./sessionCache.js";

describe("sessionCache", () => {
  test("caches sessions in LRU order and normalizes workspace keys", () => {
    const cache = createSessionDetailCache<SessionSnapshotSummary>({ maxEntries: 4 });
    expect(sessionCacheKey("E:\\Workspace\\Repo\\", "s1")).toBe("e:\\workspace\\repo::s1");

    cache.set("E:\\Workspace\\Repo", "s1", { id: "s1", createdAt: "t", updatedAt: "u1" }, 40);
    expect(cache.get("e:/Workspace/Repo", "s1")?.session.id).toBe("s1");

    for (const id of ["s2", "s3", "s4", "s5"]) {
      cache.set("E:\\Workspace\\Repo", id, { id, createdAt: "t", updatedAt: "u" }, 40);
    }
    expect(cache.size()).toBe(4);
    expect(cache.get("E:\\Workspace\\Repo", "s1")).toBeUndefined();
    expect(cache.get("E:\\Workspace\\Repo", "s5")?.session.id).toBe("s5");

    cache.invalidate("e:/Workspace/Repo", "s5");
    expect(cache.get("E:\\Workspace\\Repo", "s5")).toBeUndefined();
  });

  test("coalesces concurrent fetches for the same request key", async () => {
    const cache = createSessionDetailCache<SessionSnapshotSummary>();
    let fetchCount = 0;
    const loader = async () => {
      fetchCount += 1;
      await Promise.resolve();
      return { id: "s1", createdAt: "t", updatedAt: "u" };
    };

    const [a, b] = await Promise.all([
      cache.getOrStartFetch("k1", loader),
      cache.getOrStartFetch("k1", loader),
    ]);
    expect(fetchCount).toBe(1);
    expect(a.id).toBe("s1");
    expect(b.id).toBe("s1");
  });

  test("does not reuse a session detail fetch after invalidation", async () => {
    const cache = createSessionDetailCache<SessionSnapshotSummary>();
    const requestKey = `${sessionCacheKey("workspace", "s1")}::tail=40`;
    let resolveOld!: (value: SessionSnapshotSummary) => void;
    let fetchCount = 0;
    cache.set("workspace", "s1", {
      id: "s1",
      createdAt: "t",
      updatedAt: "cached",
      messages: ["cached pre-run snapshot"],
    }, 40);
    const oldRequest = cache.getOrStartFetch(requestKey, () => {
      fetchCount += 1;
      return new Promise<SessionSnapshotSummary>((resolve) => { resolveOld = resolve; });
    });

    cache.invalidate("workspace", "s1");
    expect(cache.get("workspace", "s1")).toBeUndefined();
    const refreshedRequest = cache.getOrStartFetch(requestKey, async () => {
      fetchCount += 1;
      return { id: "s1", createdAt: "t", updatedAt: "new", messages: ["new turn"] };
    });
    resolveOld({ id: "s1", createdAt: "t", updatedAt: "old", messages: ["pre-run snapshot"] });

    const [oldResult, refreshedResult] = await Promise.all([oldRequest, refreshedRequest]);
    expect(oldResult.updatedAt).toBe("old");
    expect(refreshedResult.updatedAt).toBe("new");
    expect(fetchCount).toBe(2);
  });

  test("detects meaningful session detail diffs and creates optimistic placeholders", () => {
    const base: SessionSnapshotSummary = {
      id: "s1",
      createdAt: "2026-12-25T00:00:00Z",
      updatedAt: "2026-12-25T00:01:00Z",
      title: "Hello",
      messages: [{ role: "user", content: "hi" }],
      turns: [{ status: "completed" }],
      usage: { calls: 1 },
    };

    expect(sessionDetailChanged(base, { ...base })).toBe(false);
    expect(sessionDetailChanged(base, { ...base, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hey" }] })).toBe(true);
    expect(sessionDetailChanged(base, { ...base, turns: [{ status: "interrupted" }] })).toBe(true);

    const placeholder = buildOptimisticSessionPlaceholder<SessionSnapshotSummary>("s1", {
      id: "s1",
      createdAt: "2026-12-25T00:00:00Z",
      updatedAt: "2026-12-25T00:01:00Z",
      title: "Preview Title",
    });
    expect(placeholder.title).toBe("Preview Title");
    expect(placeholder.messages).toEqual([]);
  });
});
