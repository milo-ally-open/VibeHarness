import { describe, expect, test } from "bun:test";
import {
  buildOptimisticSessionPlaceholder,
  createSessionDetailCache,
  SessionDetailFetchInvalidatedError,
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
    const staleCommit = oldRequest.then(
      (result) => cache.set("workspace", "s1", result, 40),
      () => undefined,
    );

    await Promise.resolve();
    cache.invalidate("workspace", "s1");
    expect(cache.get("workspace", "s1")).toBeUndefined();
    const refreshedRequest = cache.getOrStartFetch(requestKey, async () => {
      fetchCount += 1;
      return { id: "s1", createdAt: "t", updatedAt: "new", messages: ["new turn"] };
    });
    resolveOld({ id: "s1", createdAt: "t", updatedAt: "old", messages: ["pre-run snapshot"] });

    const [oldResult, refreshedResult] = await Promise.all([
      oldRequest.catch((error: unknown) => error),
      refreshedRequest,
      staleCommit,
    ]).then(([old, refreshed]) => [old, refreshed] as const);
    expect(oldResult).toBeInstanceOf(SessionDetailFetchInvalidatedError);
    expect(refreshedResult.updatedAt).toBe("new");
    expect(fetchCount).toBe(2);
    expect(cache.get("workspace", "s1")).toBeUndefined();
    cache.set("workspace", "s1", refreshedResult, 40);
    expect(cache.get("workspace", "s1")?.session.updatedAt).toBe("new");
  });

  test("workspace invalidation detaches pending detail fetches for that workspace only", async () => {
    const cache = createSessionDetailCache<SessionSnapshotSummary>();
    const staleRequestKey = `${sessionCacheKey("workspace-a", "s1")}::tail=40`;
    const otherRequestKey = `${sessionCacheKey("workspace-b", "s1")}::tail=40`;
    let resolveStale!: (value: SessionSnapshotSummary) => void;
    let otherFetches = 0;
    const staleRequest = cache.getOrStartFetch(staleRequestKey, () =>
      new Promise<SessionSnapshotSummary>((resolve) => { resolveStale = resolve; }));
    await Promise.resolve();
    const otherRequest = cache.getOrStartFetch(otherRequestKey, async () => {
      otherFetches += 1;
      return { id: "s1", createdAt: "t", updatedAt: "workspace-b" };
    });

    cache.invalidateWorkspace("workspace-a");
    const refreshedRequest = cache.getOrStartFetch(staleRequestKey, async () => ({
      id: "s1", createdAt: "t", updatedAt: "workspace-a-new",
    }));
    resolveStale({ id: "s1", createdAt: "t", updatedAt: "workspace-a-old" });

    const [staleResult, refreshed, other] = await Promise.all([
      staleRequest.catch((error: unknown) => error), refreshedRequest, otherRequest,
    ]);
    expect(staleResult).toBeInstanceOf(SessionDetailFetchInvalidatedError);
    expect(refreshed.updatedAt).toBe("workspace-a-new");
    expect(other.updatedAt).toBe("workspace-b");
    expect(otherFetches).toBe(1);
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
