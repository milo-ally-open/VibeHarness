import { expect, test } from "bun:test";
import { ActiveRuns } from "./activeRuns.js";

test("active Agent runs can be aborted by session and released after completion", () => {
  const runs = new ActiveRuns();
  const controller = new AbortController();

  expect(runs.abort("session-a", "No run.")).toBe(false);
  expect(runs.register("session-a", controller)).toBe(true);
  expect(runs.size).toBe(1);
  expect(runs.has("session-a")).toBe(true);
  expect(runs.register("session-a", new AbortController())).toBe(false);
  expect(runs.abort("session-a", "Stopped by user.")).toBe(true);
  expect(controller.signal.aborted).toBe(true);
  expect((controller.signal.reason as DOMException).message).toBe("Stopped by user.");

  runs.finish("session-a", controller);
  expect(runs.size).toBe(0);
  expect(runs.has("session-a")).toBe(false);
  expect(runs.abort("session-a", "No run.")).toBe(false);
});

test("server shutdown aborts and releases every active Agent run", () => {
  const runs = new ActiveRuns();
  const first = new AbortController();
  const second = new AbortController();
  runs.register("session-a", first);
  runs.register("session-b", second);

  runs.abortAll("Server shutdown.");

  expect(first.signal.aborted).toBe(true);
  expect(second.signal.aborted).toBe(true);
  expect(runs.abort("session-a", "No run.")).toBe(false);
  expect(runs.abort("session-b", "No run.")).toBe(false);
});
