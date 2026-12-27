import { expect, test } from "bun:test";
import { anchorRunEventsToLatestTurn, groupChatTurns, latestToolActivityTurnIndex, shouldShowWorkingIndicator } from "./messageTurns.js";

test("hides the waiting line as soon as the current turn starts assistant output", () => {
  const messages = [
    { role: "user", content: "first" },
    { role: "assistant", content: "previous answer" },
    { role: "user", content: "second" },
  ];
  expect(shouldShowWorkingIndicator(true, messages, [])).toBe(true);
  expect(shouldShowWorkingIndicator(true, messages, [
    { type: "assistant_reasoning_stream", text: "thinking", turnIndex: 2 },
    { type: "tool_start", tool: "read", callId: "read-1", turnIndex: 2 },
  ])).toBe(false);
  expect(shouldShowWorkingIndicator(true, messages, [
    { type: "tool_start", tool: "read", callId: "read-1", turnIndex: 2 },
  ])).toBe(false);
  expect(shouldShowWorkingIndicator(true, messages, [
    { type: "assistant_stream", text: "Here is", turnIndex: 2 },
  ])).toBe(false);
  expect(shouldShowWorkingIndicator(true, [...messages, { role: "assistant", content: "Answer" }], [])).toBe(false);
  expect(shouldShowWorkingIndicator(false, messages, [])).toBe(false);
});
import type { ToolLifecycleEvent } from "./toolEvents.js";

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

test("keeps tool events anchored to their assistant message even when timestamps collide or skew", () => {
  const sameTimestamp = "2026-12-26T06:20:00.000Z";
  const turns = groupChatTurns([
    { role: "user", content: "Move to WeChat and double click.", createdAt: sameTimestamp },
    {
      role: "assistant",
      content: "",
      reasoning: "Step 1 thought",
      createdAt: sameTimestamp,
      toolCalls: [{ id: "call-1", name: "windows", arguments: { action: "list" } }],
    },
    { role: "tool", name: "windows", toolCallId: "call-1", content: "no window", createdAt: sameTimestamp },
    {
      role: "assistant",
      content: "",
      reasoning: "Step 2 thought",
      createdAt: sameTimestamp,
      toolCalls: [{ id: "call-2", name: "mouse", arguments: { action: "double_click" } }],
    },
    { role: "tool", name: "mouse", toolCallId: "call-2", content: "clicked", createdAt: sameTimestamp },
    {
      role: "assistant",
      content: "",
      reasoning: "Step 3 thought",
      createdAt: sameTimestamp,
      toolCalls: [{ id: "call-3", name: "wait", arguments: { ms: 2000 } }],
    },
    { role: "tool", name: "wait", toolCallId: "call-3", content: "aborted", isError: true, createdAt: sameTimestamp },
  ], [
    // Early start before assistant createdAt, normal result, and aborted result without tool_start.
    { type: "tool_result", callId: "call-1", tool: "windows", startedAt: Date.parse(sameTimestamp) - 500, turnIndex: 1 },
    { type: "tool_result", callId: "call-2", tool: "mouse", startedAt: Date.parse(sameTimestamp), turnIndex: 1 },
    { type: "tool_result", callId: "call-3", tool: "wait", isError: true, receivedAt: Date.parse(sameTimestamp) + 5000, turnIndex: 1 },
  ]);

  expect(turns).toHaveLength(1);
  expect(turns[0]?.items.flatMap((item) => {
    if (item.kind === "event") return [`tool:${String(item.event.callId)}`];
    if (item.message.role === "assistant") return [`thought:${item.message.reasoning}`];
    if (item.message.role === "user") return ["user"];
    return [];
  })).toEqual([
    "user",
    "thought:Step 1 thought",
    "tool:call-1",
    "thought:Step 2 thought",
    "tool:call-2",
    "thought:Step 3 thought",
    "tool:call-3",
  ]);
});

test("pins live events to their run turnIndex even if messages are transiently stale", () => {
  const messages = [
    { role: "user", content: "First turn", createdAt: "2026-12-26T06:20:00.000Z" },
    { role: "assistant", content: "Stopped", createdAt: "2026-12-26T06:20:05.000Z" },
  ];
  const liveInput: ToolLifecycleEvent[] = [
    { type: "assistant_reasoning_stream", text: "Turn 2 thought", receivedAt: Date.parse("2026-12-26T06:21:00.000Z") },
    { type: "tool_start", callId: "t2-call", tool: "windows", receivedAt: Date.parse("2026-12-26T06:21:01.000Z") },
  ];
  const anchored = anchorRunEventsToLatestTurn(liveInput, messages, 2);

  expect(anchored.every((event) => event.turnIndex === 2)).toBe(true);
});

test("aligns turnIndex to user turns when leading non-user messages exist and pins user message first", () => {
  const turns = groupChatTurns([
    {
      role: "assistant",
      content: "Orphan tail from earlier turn",
      reasoning: "Old tail thought",
      createdAt: "2026-12-26T08:00:00.000Z",
    },
    { role: "tool", name: "calc", toolCallId: "old-call", content: "42", createdAt: "2026-12-26T08:00:01.000Z" },
    { role: "user", content: "First visible prompt", createdAt: "2026-12-26T08:01:05.000Z" },
    { role: "assistant", content: "First visible answer", createdAt: "2026-12-26T08:01:10.000Z" },
    { role: "user", content: "Second visible prompt", createdAt: "2026-12-26T08:02:10.000Z" },
  ], [
    {
      type: "assistant_reasoning_stream",
      text: "Second turn live thought",
      turnIndex: 2,
      // Simulate clock skew where an event timestamp precedes the user message's createdAt.
      receivedAt: Date.parse("2026-12-26T08:02:00.000Z"),
    },
    {
      type: "tool_start",
      callId: "calc-2",
      tool: "calculator",
      turnIndex: 2,
      receivedAt: Date.parse("2026-12-26T08:02:02.000Z"),
    },
  ]);

  expect(turns).toHaveLength(3);
  expect(turns[0]?.items.map((item) => item.kind === "message" ? item.message.content : item.event.type)).toEqual([
    "Orphan tail from earlier turn",
    "42",
  ]);
  expect(turns[1]?.items.map((item) => item.kind === "message" ? item.message.content : item.event.type)).toEqual([
    "First visible prompt",
    "First visible answer",
  ]);
  expect(turns[2]?.items.map((item) => item.kind === "message" ? item.message.content : item.event.type)).toEqual([
    "Second visible prompt",
    "assistant_reasoning_stream",
    "tool_start",
  ]);
});
