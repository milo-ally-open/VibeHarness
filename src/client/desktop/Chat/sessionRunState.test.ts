import { expect, test } from "bun:test";
import {
  finishSessionRun,
  mergeRunMetrics,
  shouldIgnoreRunEventAfterTerminal,
  updateSessionRunState,
  type SessionRunState,
} from "./sessionRunState.js";

type Run = SessionRunState<string, string, number>;
const empty: Run = {
  busy: false,
  events: [],
  toolProgress: null,
  metrics: null,
  status: "就绪",
};

test("switching conversations retains independent active run state", () => {
  const first = updateSessionRunState({}, "session-a", empty, () => ({
    ...empty,
    busy: true,
    status: "Agent 正在思考…",
    events: ["A:partial output"],
  }));
  const both = updateSessionRunState(first, "session-b", empty, () => ({
    ...empty,
    busy: true,
    status: "Agent 正在思考…",
    events: ["B:partial output"],
  }));

  expect(both["session-a"]).toMatchObject({ busy: true, events: ["A:partial output"] });
  expect(both["session-b"]).toMatchObject({ busy: true, events: ["B:partial output"] });

  const completedA = updateSessionRunState(both, "session-a", empty, (run) => ({
    ...run,
    busy: false,
    status: "就绪",
    events: [...run.events, "A:done"],
  }));
  expect(completedA["session-a"]).toMatchObject({ busy: false, events: ["A:partial output", "A:done"] });
  expect(completedA["session-b"]).toMatchObject({ busy: true, events: ["B:partial output"] });
});

test("all terminal outcomes clear busy and tool progress without dropping the transcript", () => {
  const running: Run = {
    ...empty,
    busy: true,
    events: ["reasoning", "tool_start"],
    toolProgress: "正在运行 read…",
    status: "正在运行 read…",
  };

  expect(finishSessionRun(running, "就绪")).toEqual({
    ...running,
    busy: false,
    toolProgress: null,
    status: "就绪",
  });
  expect(finishSessionRun(running, "已达到预算上限")).toMatchObject({
    busy: false,
    toolProgress: null,
    events: ["reasoning", "tool_start"],
    status: "已达到预算上限",
  });
});

test("terminal SSE streams ignore late activity but accept trailing diagnostics", () => {
  expect(shouldIgnoreRunEventAfterTerminal(false, "tool_start")).toBe(false);
  expect(shouldIgnoreRunEventAfterTerminal(true, "assistant_reasoning_stream")).toBe(true);
  expect(shouldIgnoreRunEventAfterTerminal(true, "tool_result")).toBe(true);
  expect(shouldIgnoreRunEventAfterTerminal(true, "run_metrics")).toBe(false);
  expect(shouldIgnoreRunEventAfterTerminal(true, "session_usage")).toBe(false);
  expect(shouldIgnoreRunEventAfterTerminal(true, "turn_journal_error")).toBe(false);
});

test("final run metrics retain the latest request context breakdown", () => {
  const contextUsage = {
    usedTokens: 120,
    source: "estimate",
    breakdown: { system: 10, tools: 50, skills: 10, messages: 45, other: 5 },
  };
  const live = { usage: { inputTokens: 120 }, contextUsage };
  const final = { usage: { inputTokens: 125 } };
  expect(mergeRunMetrics<typeof live | typeof final>(live, final)).toEqual({ ...final, contextUsage });
  expect(mergeRunMetrics(null, final)).toEqual(final);
  const next = { ...live, contextUsage: { ...contextUsage, usedTokens: 200 } };
  expect(mergeRunMetrics(live, next)).toEqual(next);
});
