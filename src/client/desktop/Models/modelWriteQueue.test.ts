import { expect, test } from "bun:test";
import { createModelWriteQueue } from "./modelWriteQueue.js";

test("rapid selections are serialized and failure restores the last saved model", async () => {
  const queue = createModelWriteQueue<number>();
  const calls: string[] = [];
  const outcomes: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = queue.enqueue("session", "original", async () => {
    calls.push("first");
    await gate;
    return { model: "first", usage: 12 };
  }, (result) => outcomes.push(result));
  const second = queue.enqueue("session", "original", async () => {
    calls.push("second");
    throw new Error("offline");
  }, (result) => outcomes.push(result));
  await Promise.resolve();
  expect(calls).toEqual([]);
  release();
  await Promise.all([first, second]);
  expect(calls).toEqual(["first", "second"]);
  expect(outcomes).toHaveLength(1);
  expect(outcomes[0]).toMatchObject({ committed: { model: "first", usage: 12 }, failure: { error: new Error("offline") } });
});

test("different sessions can save independently", async () => {
  const queue = createModelWriteQueue<number>();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = queue.enqueue("a", "old", async () => { await gate; return { model: "a" }; }, () => {});
  const saved: string[] = [];
  await queue.enqueue("b", "old", async () => ({ model: "b" }), ({ committed }) => saved.push(committed.model));
  expect(saved).toEqual(["b"]);
  release();
  await first;
});

test("sending waits for selections added while the first write is pending", async () => {
  const queue = createModelWriteQueue<number>();
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
  const first = queue.enqueue("session", "original", async () => {
    await firstGate;
    return { model: "first", usage: 1 };
  }, () => {});
  const idle = queue.waitForIdle("session");
  const second = queue.enqueue("session", "original", async () => {
    await secondGate;
    return { model: "second", usage: 2 };
  }, () => {});
  releaseFirst();
  await first;
  releaseSecond();
  expect(await idle).toEqual({ model: "second", usage: 2 });
  await second;
  expect(await queue.waitForIdle("session")).toBeUndefined();
});

test("sending uses the last saved model when the latest selection fails", async () => {
  const queue = createModelWriteQueue<number>();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = queue.enqueue("session", "original", async () => {
    await gate;
    return { model: "saved", usage: 3 };
  }, () => {});
  const second = queue.enqueue("session", "original", async () => {
    throw new Error("offline");
  }, () => {});
  const idle = queue.waitForIdle("session");
  expect(await queue.waitForIdle("other")).toBeUndefined();
  release();
  expect(await idle).toEqual({ model: "saved", usage: 3 });
  await Promise.all([first, second]);
});
