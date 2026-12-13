import { describe, expect, it } from "bun:test";
import type { AgentEventPayload, AgentLoop } from "@vibeharness/loop";
import { runtimeWithLoop } from "./fakes.js";

function scriptedLoop(payloads: readonly AgentEventPayload[]): AgentLoop {
  return {
    id: "scripted",
    async *run() {
      for (const payload of payloads) yield payload;
    },
    async cancel() {},
    async dispose() {},
  };
}

async function collect(runtime: Awaited<ReturnType<typeof runtimeWithLoop>>, sessionId: string, runId?: string) {
  const events = [];
  for await (const event of runtime.run({ sessionId, message: "hello", ...(runId === undefined ? {} : { runId }) })) {
    events.push(event);
  }
  return events;
}

describe("agent event envelope", () => {
  it("stamps runId, monotonic seq, and non-decreasing timestamps", async () => {
    const runtime = await runtimeWithLoop(
      scriptedLoop([
        { type: "iteration", index: 0 },
        { type: "text_delta", text: "hi" },
        { type: "done", runId: "loop-supplied" },
      ]),
    );
    try {
      const events = await collect(runtime, "s1", "run-a");
      expect(events.map((event) => event.type)).toEqual(["iteration", "text_delta", "done"]);
      expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
      expect(events.map((event) => event.runId)).toEqual(["run-a", "run-a", "run-a"]);
      for (let index = 1; index < events.length; index += 1) {
        expect(events[index]!.ts).toBeGreaterThanOrEqual(events[index - 1]!.ts);
      }
    } finally {
      await runtime.dispose();
    }
  });

  it("keeps failed runs consistent", async () => {
    const runtime = await runtimeWithLoop({
      id: "exploding",
      async *run() {
        yield { type: "iteration", index: 0 };
        throw new Error("boom");
      },
      async cancel() {},
      async dispose() {},
    });
    try {
      await expect(collect(runtime, "s1", "run-b")).rejects.toThrow("boom");
      expect(runtime.eventsSince("run-b").map((event) => event.seq)).toEqual([1]);
      expect(runtime.activeRun("s1")).toBeUndefined();
    } finally {
      await runtime.dispose();
    }
  });

  it("replays the stamped log after the run finished", async () => {
    const runtime = await runtimeWithLoop(
      scriptedLoop([
        { type: "iteration", index: 0 },
        { type: "tool_result", tool: "read", callId: "c1", result: "ok" },
        { type: "done", runId: "loop" },
      ]),
    );
    try {
      await collect(runtime, "s1", "run-c");
      expect(runtime.eventsSince("run-c").map((event) => event.seq)).toEqual([1, 2, 3]);
      expect(runtime.eventsSince("run-c", 1).map((event) => event.type)).toEqual(["tool_result", "done"]);
      expect(runtime.eventsSince("run-c", 3)).toEqual([]);
      expect(runtime.eventsSince("missing")).toEqual([]);
    } finally {
      await runtime.dispose();
    }
  });

  it("generates a run id when the caller omits one and restarts seq per run", async () => {
    const runtime = await runtimeWithLoop(scriptedLoop([{ type: "iteration", index: 0 }, { type: "done", runId: "loop" }]));
    try {
      const first = await collect(runtime, "s1");
      const second = await collect(runtime, "s1");
      expect(first.map((event) => event.seq)).toEqual([1, 2]);
      expect(second.map((event) => event.seq)).toEqual([1, 2]);
      expect(first[0]!.runId).not.toBe(second[0]!.runId);
      expect(first[0]!.runId.length).toBeGreaterThan(0);
    } finally {
      await runtime.dispose();
    }
  });
});
