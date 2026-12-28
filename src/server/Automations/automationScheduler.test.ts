import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createScheduler, computeNextRun } = require("./automationScheduler.cjs") as {
  createScheduler(options: Record<string, unknown>): TestScheduler;
  computeNextRun(automation: Record<string, unknown>, from: number): number | null;
};

interface Automation {
  id: string;
  model?: string;
  reasoningEffort?: string;
  permissionMode?: string;
  history: Array<{ at?: string; status: string; sessionId?: string; scheduledAt?: string; trigger?: string; error?: string }>;
  decisions: Array<{ outcome: string; result?: string; sessionId?: string; error?: string }>;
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


test("persists execution configuration, passes it to hooks, and tracks manual run metadata", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-automation-config-"));
  directories.push(directory);
  const seenOpen: Array<Record<string, unknown>> = [];
  const seenDeliver: Array<Record<string, unknown>> = [];
  const scheduler = createScheduler({
    filePath: () => join(directory, "automations.json"),
    openSession: async (input: Record<string, unknown>) => { seenOpen.push(input); return { sessionId: "configured-session" }; },
    deliver: async (input: Record<string, unknown>) => { seenDeliver.push(input); },
  });
  try {
    const task = scheduler.save({
      title: "Configured run",
      prompt: "Check the build",
      cwd: directory,
      kind: "daily",
      time: "09:00",
      autonomy: "auto",
      permissionMode: "full",
      model: "anthropic/claude-test",
      reasoningEffort: "high",
    });
    expect(task).toMatchObject({ permissionMode: "full", model: "anthropic/claude-test", reasoningEffort: "high" });
    expect(await scheduler.runNow(task.id)).toBe(true);
    expect(seenOpen[0]).toMatchObject({ cwd: directory, automation: { permissionMode: "full", model: "anthropic/claude-test" } });
    expect(seenDeliver[0]).toMatchObject({ sessionId: "configured-session", automation: { reasoningEffort: "high" } });
    expect(scheduler.list()[0]?.history[0]).toMatchObject({ status: "started", trigger: "manual", sessionId: "configured-session" });
    scheduler.handleApprovalStatus("configured-session", "approval-1", true);
    expect(scheduler.list()[0]?.history[0]?.status).toBe("waiting_approval");
    scheduler.handleApprovalStatus("configured-session", "approval-1", false);
    expect(scheduler.list()[0]?.history[0]?.status).toBe("started");
    scheduler.handleTurnComplete("configured-session", "completed");
    expect(scheduler.list()[0]?.history[0]?.status).toBe("ok");
  } finally {
    scheduler.stop();
  }
});

test("keeps legacy tasks guarded and converts prior-process runs to an error on restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-automation-recovery-"));
  directories.push(directory);
  const filePath = join(directory, "automations.json");
  let now = Date.now();
  const first = createScheduler({
    filePath: () => filePath,
    now: () => now,
    openSession: async () => ({ sessionId: "legacy-session" }),
    deliver: async () => undefined,
  });
  const task = first.save({ title: "Legacy", prompt: "Review", cwd: directory, kind: "daily", time: "23:59" });
  expect(task.permissionMode).toBe("ask");
  expect(await first.runNow(task.id)).toBe(true);
  first.stop();

  now += 1;
  const second = createScheduler({
    filePath: () => filePath,
    now: () => now,
    openSession: async () => ({ sessionId: "should-not-open" }),
    deliver: async () => undefined,
  });
  try {
    second.start();
    const recovered = second.list()[0]!;
    expect(recovered.history[0]).toMatchObject({ status: "error", sessionId: "legacy-session" });
    expect(recovered.history[0]?.error).toContain("server restarted");
    expect(recovered.decisions[0]).toMatchObject({ result: "error" });
  } finally {
    second.stop();
  }
});
