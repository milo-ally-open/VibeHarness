import { expect, test } from "bun:test";
import { BackgroundJobs } from "./backgroundJobs.js";

test("foreground jobs can detach and be awaited only by their owning session", async () => {
  const jobs = new BackgroundJobs();
  let finish!: () => void;
  const id = jobs.start("session-a", "test", async () => {
    await new Promise<void>((resolve) => { finish = resolve; });
    return { content: "done" };
  }, "call-1");
  const foreground = jobs.foreground("session-a", id);
  await Promise.resolve();
  expect(jobs.detach("session-b", id)).toBe(false);
  expect(jobs.detach("session-a", id)).toBe(true);
  expect(JSON.parse((await foreground).content)).toEqual({ id, status: "running" });
  await expect(jobs.operate("session-b", id, "status")).rejects.toThrow();
  finish();
  expect((await jobs.operate("session-a", id, "wait", 1000)).result?.content).toBe("done");
  await jobs.dispose();
});

test("cancelling a job signals its worker and records cancellation", async () => {
  const jobs = new BackgroundJobs();
  const id = jobs.start("s", "test", (signal) => new Promise((resolve) => {
    if (signal.aborted) resolve({ content: "cancelled" });
    else signal.addEventListener("abort", () => resolve({ content: "cancelled" }), { once: true });
  }));
  await jobs.operate("s", id, "cancel");
  expect((await jobs.operate("s", id, "wait", 1000)).status).toBe("cancelled");
  await jobs.dispose();
});

test("cancellation waits for worker cleanup", async () => {
  const jobs = new BackgroundJobs();
  let cleaned = false;
  const id = jobs.start("s", "test", async (signal) => {
    await new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
    await Bun.sleep(25);
    cleaned = true;
    return { content: "stopped" };
  });
  expect((await jobs.operate("s", id, "cancel")).status).toBe("cancelled");
  expect(cleaned).toBe(true);
  await jobs.dispose();
});

test("running jobs expose bounded UTF-8 output only to their session", async () => {
  const jobs = new BackgroundJobs();
  let finish!: () => void;
  const id = jobs.start("s", "test", async (_signal, output) => {
    const text = Buffer.from("你好");
    output("stdout", text.subarray(0, 2));
    output("stdout", text.subarray(2));
    output("stderr", Buffer.from(" error"));
    output("stdout", Buffer.from("x".repeat(70_000)));
    await new Promise<void>((resolve) => { finish = resolve; });
    return { content: "done" };
  });
  await Promise.resolve();
  expect((await jobs.operate("s", id, "status")).output.length).toBe(65_536);
  await expect(jobs.operate("other", id, "status")).rejects.toThrow();
  finish();
  await jobs.operate("s", id, "wait");
  await jobs.dispose();
});
