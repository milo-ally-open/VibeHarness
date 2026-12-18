import { expect, test } from "bun:test";
import { anchorRunEventsToLatestTurn, groupChatTurns, latestToolActivityTurnIndex } from "./messageTurns.js";

test("groups assistant messages under the latest user message", () => {
  const turns = groupChatTurns([
    { role: "user", content: "first", createdAt: "2026-12-14T10:00:00.000Z" },
    { role: "assistant", content: "answer one", createdAt: "2026-12-14T10:00:01.000Z" },
    { role: "user", content: "second", createdAt: "2026-12-14T10:01:00.000Z" },
    { role: "assistant", content: "answer two", createdAt: "2026-12-14T10:01:01.000Z" },
  ], []);

  expect(turns).toHaveLength(2);
  expect(turns.map((turn) => turn.items.map((item) =>
    item.kind === "message" ? item.message.content : "event"))).toEqual([
    ["first", "answer one"],
    ["second", "answer two"],
  ]);
});

test("places live tool activity before the assistant response it produced", () => {
  const turns = groupChatTurns([
    { role: "user", content: "inspect the project", createdAt: "2026-12-14T10:00:00.000Z" },
    { role: "assistant", content: "I found it.", createdAt: "2026-12-14T10:00:03.000Z" },
  ], [
    { type: "tool_start", callId: "read-1", receivedAt: Date.parse("2026-12-14T10:00:01.000Z") },
    { type: "tool_result", callId: "read-1", receivedAt: Date.parse("2026-12-14T10:00:02.000Z") },
  ]);

  expect(turns).toHaveLength(1);
  expect(turns[0]?.items.map((item) => item.kind === "message"
    ? item.message.content
    : item.event.type)).toEqual([
    "inspect the project",
    "tool_start",
    "tool_result",
    "I found it.",
  ]);
});

test("keeps reasoning, tool calls, and the final answer in execution order", () => {
  const turns = groupChatTurns([
    { role: "user", content: "Search for the release date.", createdAt: "2026-12-15T10:00:00.000Z" },
    { role: "assistant", content: "The release date is listed on the official page.", createdAt: "2026-12-15T10:00:04.000Z" },
  ], [
    { type: "assistant_reasoning_stream", text: "I should check the official source.", receivedAt: "2026-12-15T10:00:01.000Z" },
    { type: "tool_start", callId: "search", tool: "web_search", receivedAt: "2026-12-15T10:00:02.000Z" },
    { type: "tool_result", callId: "search", tool: "web_search", receivedAt: "2026-12-15T10:00:03.000Z" },
  ]);

  expect(turns[0]?.items.map((item) => item.kind === "message"
    ? item.message.role === "user" ? "user" : "reply"
    : item.event.type)).toEqual([
    "user",
    "assistant_reasoning_stream",
    "tool_start",
    "tool_result",
    "reply",
  ]);
});

test("rebases only current-run events while retaining historical persisted event turns", () => {
  const messages = [
    { role: "user", content: "first", createdAt: "2026-12-14T10:00:00.000Z" },
    { role: "assistant", content: "answer one", createdAt: "2026-12-14T10:00:03.000Z" },
    { role: "user", content: "second", createdAt: "2026-12-14T10:01:00.000Z" },
    { role: "assistant", content: "answer two", createdAt: "2026-12-14T10:01:03.000Z" },
  ];
  const persisted = { type: "tool_result", callId: "first-call", turnIndex: 1, receivedAt: Date.parse("2026-12-14T10:00:02.000Z") };
  const live = anchorRunEventsToLatestTurn([
    { type: "tool_result", callId: "current-call", turnIndex: 1, receivedAt: Date.parse("2026-12-14T10:01:02.000Z") },
  ], messages);
  const turns = groupChatTurns(messages, [persisted, ...live]);

  expect(turns.map((turn) => turn.items.map((item) => item.kind === "message"
    ? item.message.content
    : item.event.callId))).toEqual([
    ["first", "first-call", "answer one"],
    ["second", "current-call", "answer two"],
  ]);
});

test("keeps live events visible when a run has no persisted messages yet", () => {
  const turns = groupChatTurns([], [
    { type: "tool_start", callId: "read-1", receivedAt: 100 },
  ]);

  expect(turns).toHaveLength(1);
  expect(turns[0]?.items).toEqual([
    { kind: "event", index: 0, event: { type: "tool_start", callId: "read-1", receivedAt: 100 } },
  ]);
});

test("selects the newest current-run activity even when run turnIndex restarts at one", () => {
  const turns = groupChatTurns([
    { role: "user", content: "Read a file" },
    { role: "assistant", content: "I read it." },
    { role: "user", content: "Thanks" },
    { role: "assistant", content: "You're welcome." },
  ], [
    { type: "tool_result", callId: "read-1", tool: "read", result: "file contents", turnIndex: 2 },
  ]);

  expect(latestToolActivityTurnIndex(turns)).toBe(1);
});
