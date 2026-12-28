import { expect, test } from "bun:test";
import { appendQueuedSteerMessage, markSteerMessageDelivered, reconcileQueuedSteerMessage } from "./steerTimeline.js";

test("shows an accepted steer immediately and updates that same item at delivery", () => {
  const queued = appendQueuedSteerMessage([], {
    queueId: "steer-1",
    text: "After this tool, inspect the failing test.",
    receivedAt: 10,
  });
  expect(queued).toEqual([{
    type: "steer_message",
    queueId: "steer-1",
    text: "After this tool, inspect the failing test.",
    status: "queued",
    receivedAt: 10,
  }]);

  const delivered = markSteerMessageDelivered(queued, {
    queueId: "steer-1",
    text: "After this tool, inspect the failing test.",
    receivedAt: 20,
  });
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toMatchObject({ queueId: "steer-1", status: "delivered", receivedAt: 20 });
});

test("places a delivery after tool events and does not duplicate an early delivery", () => {
  const events = appendQueuedSteerMessage([
    { type: "tool_start", callId: "tool-1", receivedAt: 5 },
    { type: "tool_result", callId: "tool-1", receivedAt: 15 },
  ], {
    queueId: "steer-2",
    text: "Use a different path.",
    receivedAt: 16,
  });
  const delivered = markSteerMessageDelivered(events, {
    queueId: "steer-2",
    text: "Use a different path.",
    receivedAt: 17,
  });
  expect(delivered.map((event) => event.type)).toEqual([
    "tool_start",
    "tool_result",
    "steer_message",
  ]);
  expect(appendQueuedSteerMessage(delivered, {
    queueId: "steer-2",
    text: "Use a different path.",
    receivedAt: 18,
  })).toHaveLength(3);
});
test("reconciles a local pending key to the backend queue ID without dropping text", () => {
  const pending = appendQueuedSteerMessage([], {
    queueId: "local-id",
    text: "Check the last tool result.",
    receivedAt: 10,
  });
  const reconciled = reconcileQueuedSteerMessage(pending, "local-id", "server-id");
  expect(reconciled).toEqual([expect.objectContaining({
    type: "steer_message",
    queueId: "server-id",
    text: "Check the last tool result.",
    status: "queued",
  })]);
  const deliveredFirst = markSteerMessageDelivered([], {
    queueId: "server-id",
    text: "Check the last tool result.",
    receivedAt: 20,
  });
  expect(reconcileQueuedSteerMessage([...pending, ...deliveredFirst], "local-id", "server-id"))
    .toHaveLength(1);
});