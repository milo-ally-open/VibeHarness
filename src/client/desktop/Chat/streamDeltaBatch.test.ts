import { expect, test } from "bun:test";
import { appendCoalescedStreamEvents, createStreamDeltaBatch } from "./streamDeltaBatch.js";

function fakeScheduler() {
  const callbacks = new Map<number, () => void>();
  let nextId = 0;
  return {
    schedule(callback: () => void, _delay: number) {
      const id = ++nextId;
      callbacks.set(id, callback);
      return id;
    },
    cancel(timer: unknown) {
      callbacks.delete(timer as number);
    },
    tick() {
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const callback of pending) callback();
    },
  };
}

test("shows the first delta immediately and batches later deltas", () => {
  const scheduler = fakeScheduler();
  const batches: string[][] = [];
  const batch = createStreamDeltaBatch<string>(
    (events) => batches.push([...events]),
    50,
    scheduler.schedule,
    scheduler.cancel,
  );

  batch.push("first");
  batch.push("second");
  batch.push("third");

  expect(batches).toEqual([["first"]]);
  scheduler.tick();
  expect(batches).toEqual([["first"], ["second", "third"]]);
});

test("flushes at a non-delta boundary and discards on reset", () => {
  const scheduler = fakeScheduler();
  const batches: string[][] = [];
  const batch = createStreamDeltaBatch<string>(
    (events) => batches.push([...events]),
    50,
    scheduler.schedule,
    scheduler.cancel,
  );

  batch.push("first");
  batch.push("before tool");
  batch.flush();
  expect(batches).toEqual([["first"], ["before tool"]]);

  batch.push("visible immediately");
  batch.push("discarded before timer");
  batch.discard();
  scheduler.tick();
  expect(batches).toEqual([
    ["first"],
    ["before tool"],
    ["visible immediately"],
  ]);
});

test("coalesces adjacent text_delta and reasoning_delta events without losing order", () => {
  const merged = appendCoalescedStreamEvents(
    [{ type: "reasoning_delta", text: "Think " }],
    [
      { type: "reasoning_delta", text: "more." },
      { type: "text_delta", text: "Hello " },
      { type: "text_delta", text: "world" },
      { type: "tool_start", text: undefined },
      { type: "text_delta", text: "!" },
    ],
  );
  expect(merged).toEqual([
    { type: "reasoning_delta", text: "Think more." },
    { type: "text_delta", text: "Hello world" },
    { type: "tool_start", text: undefined },
    { type: "text_delta", text: "!" },
  ]);
});
