import { expect, test } from "bun:test";
import { onAbort } from "./abortSignal.js";

test("observes an abort that happened before listener registration", () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;

  const remove = onAbort(controller.signal, () => { calls += 1; });
  remove();

  expect(calls).toBe(1);
});

test("observes a later abort once and removes its listener", () => {
  const controller = new AbortController();
  let calls = 0;
  const remove = onAbort(controller.signal, () => { calls += 1; });

  controller.abort();
  controller.abort();
  remove();

  expect(calls).toBe(1);
});
