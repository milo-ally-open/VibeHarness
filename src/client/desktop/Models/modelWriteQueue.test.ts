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
