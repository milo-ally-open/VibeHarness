import { expect, test } from "bun:test";
import { createSessionMutationQueue } from "./sessionMutationQueue.js";

test("mode, goal and model writes finish in order before a run starts", async () => {
  const queue = createSessionMutationQueue();
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const mode = queue.run("session", async () => {
    events.push("mode started");
    await gate;
    events.push("mode saved");
  });
  const idle = queue.waitForIdle("session").then(() => { events.push("run"); });
  const goal = queue.run("session", async () => { events.push("goal saved"); });
  const model = queue.run("session", async () => { events.push("model saved"); });
  await queue.run("other", async () => { events.push("other saved"); });
  expect(events).toEqual(["mode started", "other saved"]);
  release();
  await Promise.all([mode, goal, model, idle]);
  expect(events).toEqual(["mode started", "other saved", "mode saved", "goal saved", "model saved", "run"]);
  expect(queue.hasPending("session")).toBe(false);
});

test("a failed write does not prevent later changes or leave the session locked", async () => {
  const queue = createSessionMutationQueue();
  const failed = queue.run("session", async () => { throw new Error("offline"); });
  const next = queue.run("session", async () => "saved");
  await expect(failed).rejects.toThrow("offline");
  expect(await next).toBe("saved");
  await queue.waitForIdle("session");
  expect(queue.hasPending("session")).toBe(false);
});
