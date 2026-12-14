import { expect, test } from "bun:test";
import { groupToolActivityEvents, mergeToolLifecycleEvents } from "./toolEvents.js";

test("groups reasoning and tool events between assistant messages", () => {
  const groups = groupToolActivityEvents([
    { type: "assistant_reasoning_stream", text: "Inspecting the request." },
    { type: "tool_result", callId: "read-1", tool: "read_file", isError: false },
    { type: "assistant_stream", text: "I found the relevant file." },
    { type: "assistant_reasoning_stream", text: "Checking another detail." },
  ]);

  expect(groups.map((group) => group.kind)).toEqual(["activity", "event", "activity"]);
  expect(groups[0]).toMatchObject({
    kind: "activity",
    events: [
      { type: "assistant_reasoning_stream" },
      { type: "tool_result", callId: "read-1" },
    ],
  });
  expect(groups[1]).toMatchObject({
    kind: "event",
    event: { type: "assistant_stream" },
  });
  expect(groups[2]).toMatchObject({
    kind: "activity",
    events: [{ type: "assistant_reasoning_stream" }],
  });
});

test("merges tool start and result into one structured timeline row", () => {
  const rows = mergeToolLifecycleEvents([
    { type: "text_delta", text: "Checking " },
    { type: "text_delta", text: "the file." },
    {
      type: "tool_start",
      callId: "call-1",
      tool: "read_file",
      input: { path: "src/main.ts" },
    },
    { type: "tool_result", callId: "call-1", result: "1: export {};" },
  ]);

  expect(rows).toHaveLength(2);
  expect(rows[0]).toEqual({
    type: "assistant_stream",
    text: "Checking the file.",
    streaming: false,
  });
  expect(rows[1]).toEqual({
    type: "tool_result",
    callId: "call-1",
    tool: "read_file",
    input: { path: "src/main.ts" },
    result: "1: export {};",
  });
});

test("keeps parallel tool rows in start order and standalone results", () => {
  const rows = mergeToolLifecycleEvents([
    { type: "tool_start", callId: "first", tool: "read", input: { path: "a" } },
    { type: "tool_start", callId: "second", tool: "grep", input: { query: "x" } },
    { type: "tool_result", callId: "second", result: "match" },
    { type: "tool_result", callId: "first", result: "file" },
    { type: "tool_result", callId: "orphan", tool: "unknown", result: "saved result" },
  ]);

  expect(rows.map((event) => event.callId)).toEqual(["first", "second", "orphan"]);
  expect(rows[0]?.result).toBe("file");
  expect(rows[1]?.result).toBe("match");
});

test("folds streamed file changes into their tool row before the result arrives", () => {
  const rows = mergeToolLifecycleEvents([
    { type: "tool_start", callId: "edit-1", tool: "edit", input: { path: "a.ts" } },
    {
      type: "file_changed",
      callId: "edit-1",
      path: "a.ts",
      operation: "edit_file",
      added: 2,
      removed: 1,
      receivedAt: 150,
    },
    { type: "tool_result", callId: "edit-1", result: "Done.", receivedAt: 160 },
  ]);

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    type: "tool_result",
    callId: "edit-1",
    startedAt: undefined,
    finishedAt: 160,
    fileChanges: [{
      path: "a.ts",
      operation: "edit_file",
      added: 2,
      removed: 1,
    }],
  });
});

test("starts a new streamed assistant block after an intervening tool event", () => {
  const rows = mergeToolLifecycleEvents([
    { type: "text_delta", text: "Before" },
    { type: "tool_result", callId: "call-1", tool: "read", result: "content" },
    { type: "text_delta", text: "After" },
  ]);

  expect(rows.map((event) => event.type)).toEqual([
    "assistant_stream",
    "tool_result",
    "assistant_stream",
  ]);
  expect(rows[0]?.streaming).toBe(false);
  expect(rows[2]?.streaming).toBe(true);
});

test("closes a streamed assistant row when the run emits a terminal event", () => {
  const rows = mergeToolLifecycleEvents([
    { type: "text_delta", text: "Answer" },
    { type: "done" },
  ]);

  expect(rows[0]).toEqual({
    type: "assistant_stream",
    text: "Answer",
    streaming: false,
  });
});

test("coalesces reasoning deltas into a separate stream row and closes it at the next event", () => {
  expect(mergeToolLifecycleEvents([
    { type: "reasoning_delta", text: "Checking " },
    { type: "reasoning_delta", text: "the request." },
    { type: "text_delta", text: "Answer." },
  ])).toEqual([
    { type: "assistant_reasoning_stream", text: "Checking the request.", streaming: false },
    { type: "assistant_stream", text: "Answer.", streaming: true },
  ]);
});
