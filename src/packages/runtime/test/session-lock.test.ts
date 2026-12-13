import { describe, expect, it } from "bun:test";
import { SessionBusyError } from "@vibeharness/system";
import type { AgentLoop } from "@vibeharness/loop";
import { runtimeWithLoop } from "./fakes.js";

/** A loop that yields one event, waits until released, then finishes. Only the listed sessions wait. */
function gatedLoop(gatedSessions: readonly string[]): { loop: AgentLoop; release: () => void } {
  const gated = new Set(gatedSessions);
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    loop: {
      id: "gated",
      async *run(input) {
        yield { type: "iteration", index: 0 };
        if (gated.has(input.sessionId)) await gate;
        yield { type: "done", runId: input.runId ?? "gated" };
      },
      async cancel() {},
      async dispose() {},
    },
    release,
  };
}

async function drain(iterable: AsyncIterable<unknown>): Promise<void> {
  for await (const _event of iterable) {
    // Consume the stream.
  }
}

describe("session turn lock", () => {
  it("rejects an overlapping run on the same session and recovers afterwards", async () => {
    const { loop, release } = gatedLoop(["s1"]);
    const runtime = await runtimeWithLoop(loop);
    try {
      const iterator = runtime.run({ sessionId: "s1", message: "first", runId: "run-1" })[Symbol.asyncIterator]();
      await iterator.next();
      expect(runtime.activeRun("s1")).toBe("run-1");

      const overlapping = drain(runtime.run({ sessionId: "s1", message: "second", runId: "run-2" }));
      await expect(overlapping).rejects.toBeInstanceOf(SessionBusyError);
      await expect(overlapping).rejects.toMatchObject({ code: "SESSION_BUSY", sessionId: "s1", activeRunId: "run-1" });

      release();
      while (!(await iterator.next()).done) {
        // Finish the first run.
      }
      expect(runtime.activeRun("s1")).toBeUndefined();

      await drain(runtime.run({ sessionId: "s1", message: "third", runId: "run-3" }));
      expect(runtime.activeRun("s1")).toBeUndefined();
    } finally {
      await runtime.dispose();
    }
  });

  it("releases the lock when the loop throws", async () => {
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
      await expect(drain(runtime.run({ sessionId: "s1", message: "x" }))).rejects.toThrow("boom");
      expect(runtime.activeRun("s1")).toBeUndefined();
    } finally {
      await runtime.dispose();
    }
  });

  it("does not serialize different sessions", async () => {
    const { loop, release } = gatedLoop(["s1"]);
    const runtime = await runtimeWithLoop(loop);
    try {
      const first = runtime.run({ sessionId: "s1", message: "a", runId: "run-1" })[Symbol.asyncIterator]();
      await first.next();
      await drain(runtime.run({ sessionId: "s2", message: "b", runId: "run-2" }));
      expect(runtime.activeRun("s2")).toBeUndefined();
      expect(runtime.activeRun("s1")).toBe("run-1");
      release();
      while (!(await first.next()).done) {
        // Finish the first run.
      }
    } finally {
      await runtime.dispose();
    }
  });
});
