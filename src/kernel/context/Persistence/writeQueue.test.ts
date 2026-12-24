import { expect, test } from "bun:test";
import { AsyncKeyedWriteQueue } from "./writeQueue.js";

test("AsyncKeyedWriteQueue serializes writes per key and supports flush", async () => {
  const queue = new AsyncKeyedWriteQueue();
  const order: string[] = [];

  queue.enqueue("a", async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push("a1");
  });
  queue.enqueue("a", async () => {
    order.push("a2");
  });
  queue.enqueue("b", async () => {
    order.push("b1");
  });

  expect(queue.hasPending("a")).toBe(true);
  await queue.flush("a");
  expect(queue.hasPending("a")).toBe(false);
  expect(order.filter((item) => item.startsWith("a"))).toEqual(["a1", "a2"]);

  await queue.flush();
  expect(order).toContain("b1");
  expect(queue.hasPending("b")).toBe(false);
});
