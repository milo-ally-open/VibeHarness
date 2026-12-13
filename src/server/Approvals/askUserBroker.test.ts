import { expect, it } from "bun:test";
import { AskUserBroker } from "./askUserBroker.js";

it("rejects an invalid optional timeout", () => {
  expect(() => new AskUserBroker(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  expect(() => new AskUserBroker(0)).toThrow(RangeError);
});

function askInput(
  callId: string,
  sessionId = "session-1",
  signal?: AbortSignal,
) {
  return {
    callId,
    runId: "run-1",
    sessionId,
    questions: [{ question: "Choose one", options: ["A", "B"] }],
    ...(signal === undefined ? {} : { signal }),
  };
}

it("publishes pending questions and resolves answers by call id", async () => {
  const broker = new AskUserBroker(1000);
  let event: unknown;
  let resolved: unknown;
  broker.subscribe((value) => { event = value; });
  broker.subscribeSettled((value) => { resolved = value; });

  try {
    const response = broker.request(askInput("ask-1"));
    expect(event).toEqual({
      callId: "ask-1",
      runId: "run-1",
      sessionId: "session-1",
      questions: [{ question: "Choose one", options: ["A", "B"] }],
    });
    expect(broker.pendingForSession("session-1")).toHaveLength(1);
    expect(broker.respond("ask-1", ["B"])).toBe(true);
    expect(await response).toEqual(["B"]);
    expect(resolved).toEqual({ callId: "ask-1", sessionId: "session-1" });
    expect(broker.pendingForSession("session-1")).toEqual([]);
    expect(broker.respond("ask-1", ["A"])).toBe(false);
  } finally {
    broker.close();
  }
});

it("settles unanswered questions on cancellation, steering, timeout, and close", async () => {
  const broker = new AskUserBroker(15);
  const controller = new AbortController();
  const aborted = broker.request(askInput("ask-abort", "session-abort", controller.signal));
  controller.abort();
  expect(await aborted).toEqual(["（未回答）"]);

  const steered = broker.request(askInput("ask-steer"));
  expect(broker.cancelSession("session-1")).toBe(1);
  expect(await steered).toEqual(["（未回答）"]);

  const expired = broker.request(askInput("ask-timeout"));
  expect(await expired).toEqual(["（未回答）"]);

  const closed = broker.request(askInput("ask-close"));
  broker.close();
  expect(await closed).toEqual(["（未回答）"]);
});

it("maps child questions to the parent session and cancels through that mapping", async () => {
  const broker = new AskUserBroker(1000);
  const unlink = broker.linkSession("child", "parent");
  try {
    const response = broker.request(askInput("child-ask", "child"));
    expect(broker.pendingForSession("parent")).toHaveLength(1);
    expect(broker.cancelSession("parent")).toBe(1);
    expect(await response).toEqual(["（未回答）"]);
    unlink();
  } finally {
    broker.close();
  }
});
