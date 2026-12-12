import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createScheduler, computeNextRun } = require("./AutomationScheduler.cjs") as {
  createScheduler(options: Record<string, unknown>): TestScheduler;
  computeNextRun(automation: Record<string, unknown>, from: number): number | null;
};

interface Automation {
  id: string;
  history: Array<{ status: string; sessionId?: string }>;
  decisions: Array<{ outcome: string; result?: string }>;
}

interface TestScheduler {
  save(input: Record<string, unknown>): Automation;
  list(): Automation[];
  runNow(id: string): Promise<boolean>;
  handleTurnComplete(sessionId: string, status: string): void;
  stop(): void;
}

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

test("computes interval, calendar, cron, and one-time schedules", () => {
  const start = new Date(2026, 0, 5, 8, 0).getTime();
  const cases: Array<[Record<string, unknown>, number | null]> = [
    [{ kind: "interval", intervalMinutes: 15 }, start + 15 * 60_000],
    [{ kind: "daily", time: "09:00" }, new Date(2026, 0, 5, 9, 0).getTime()],
    [{ kind: "weekly", weekday: 1, time: "09:00" }, new Date(2026, 0, 5, 9, 0).getTime()],
    [{ kind: "monthly", dayOfMonth: 5, time: "09:00" }, new Date(2026, 0, 5, 9, 0).getTime()],
    [{ kind: "cron", cron: "0 9 * * 1-5" }, new Date(2026, 0, 5, 9, 0).getTime()],
    [{ kind: "once", onceAt: new Date(start + 60_000).toISOString() }, start + 60_000],
    [{ kind: "once", onceAt: new Date(start - 60_000).toISOString() }, null],
  ];

  for (const [automation, expected] of cases) {
    expect(computeNextRun(automation, start)).toBe(expected);
  }
});

test("persists manual runs and settles their history from Agent completion", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-automation-"));
  directories.push(directory);
  const now = Date.now();
  const delivered: string[] = [];
  const scheduler = createScheduler({
    filePath: () => join(directory, "automations.json"),
    now: () => now,
    openSession: async () => ({ sessionId: "scheduled-session" }),
    deliver: async ({ sessionId }: { sessionId: string }) => {
      delivered.push(sessionId);
    },
  });
  try {
    const automation = scheduler.save({
      title: "Daily review",
      prompt: "Review the latest changes",
      cwd: directory,
      kind: "daily",
      time: "09:00",
      autonomy: "auto",
    });

    expect(await scheduler.runNow(automation.id)).toBe(true);
    expect(delivered).toEqual(["scheduled-session"]);
    scheduler.handleTurnComplete("scheduled-session", "completed");

    expect(scheduler.list()[0]).toMatchObject({
      history: [{ status: "ok", sessionId: "scheduled-session" }],
      decisions: [{ outcome: "executed", result: "ok" }],
    });
  } finally {
    scheduler.stop();
  }
});
