import { expect, it } from "bun:test";
import { LoopGuard } from "./loopGuard.js";

it("reminds on consecutive identical results and blocks the next call after eight", () => {
  const guard = new LoopGuard();
  const reminders = Array.from({ length: 8 }, () =>
    guard.record("read", { path: "a.ts", offset: 1 }, "same output"),
  );

  expect(reminders[0]).toBeUndefined();
  expect(reminders[2]).toContain("3 times");
  expect(reminders[4]).toContain("5 times");
  expect(reminders[7]).toContain("8 times");
  expect(guard.blockNotice("read", { offset: 1, path: "a.ts" })).toContain("Blocked 'read'");
  expect(guard.blockNotice("read", { path: "a.ts", offset: 2 })).toBeUndefined();
});

it("resets the sequence when tool, arguments, or output changes", () => {
  const guard = new LoopGuard();
  for (let index = 0; index < 7; index += 1) {
    guard.record("read", { path: "a.ts" }, "same output");
  }

  expect(guard.record("read", { path: "a.ts" }, "changed output")).toBeUndefined();
  expect(guard.blockNotice("read", { path: "a.ts" })).toBeUndefined();
  expect(guard.record("write", { path: "a.ts" }, "same output")).toBeUndefined();
  expect(guard.blockNotice("read", { path: "a.ts" })).toBeUndefined();
});
