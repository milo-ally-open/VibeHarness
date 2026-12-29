import { expect, test } from "bun:test";
import {
  combinePersistedAndLiveToolEvents,
  filterPersistedToolDuplicates,
  groupToolActivityEvents,
  mergeToolLifecycleEvents,
  removePersistedAssistantDuplicates,
} from "./toolEvents.js";

test("keeps all thought and tool activity for one user turn in a single group", () => {
  const groups = groupToolActivityEvents([
    { type: "assistant_reasoning_stream", text: "Inspecting the request." },
    { type: "usage_estimate", inputTokens: 100, outputTokens: 2 },
    { type: "tool_call_progress", count: 1, tool: "read_file", chars: 8 },
    { type: "tool_result", callId: "read-1", tool: "read_file", isError: false },
    { type: "plan_updated", callId: "read-1", steps: [{ title: "Inspect", status: "completed" }] },
    { type: "assistant_stream", text: "I found the relevant file." },
    { type: "assistant_reasoning_stream", text: "Checking another detail." },
  ]);

  expect(groups.map((group) => group.kind)).toEqual(["activity"]);
  expect(groups[0]).toMatchObject({
    kind: "activity",
    events: [
      { type: "assistant_reasoning_stream" },
      { type: "tool_result", callId: "read-1" },
      { type: "plan_updated", callId: "read-1" },
      { type: "assistant_stream" },
      { type: "assistant_reasoning_stream" },
    ],
  });
});

test("keeps tool calls around a later thought in one chronological activity group", () => {
  const groups = groupToolActivityEvents([
    { type: "tool_result", callId: "first-search", tool: "web_search" },
    { type: "assistant_reasoning_stream", text: "Refining the search." },
    { type: "tool_result", callId: "second-search", tool: "web_search" },
  ]);
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({
    kind: "activity",
    events: [
      { type: "tool_result", callId: "first-search" },
      { type: "assistant_reasoning_stream", text: "Refining the search." },
      { type: "tool_result", callId: "second-search" },
    ],
  });
});

test("omits internal iteration markers from the visible tool timeline", () => {
  const groups = groupToolActivityEvents([
    { type: "assistant_reasoning_stream", text: "Reviewing the specification" },
    { type: "iteration", iteration: 2 },
    { type: "tool_result", callId: "spec-1", tool: "spec" },
  ]);

  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({
    kind: "activity",
    events: [
      { type: "assistant_reasoning_stream", text: "Reviewing the specification" },
      { callId: "spec-1", tool: "spec" },
    ],
  });
});

test("does not create an empty thinking summary for a completed run", () => {
  expect(groupToolActivityEvents([{ type: "done" }])).toEqual([]);
});

test("merges tool start and result into one structured timeline row", () => {
  const rows = mergeToolLifecycleEvents([
    { type: "text_delta", text: "Checking " },
    { type: "usage_estimate", inputTokens: 100, outputTokens: 1 },
    { type: "tool_call_progress", count: 1, tool: "read_file", chars: 3 },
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

test("keeps persisted tool cards and uses live events only for calls not saved yet", () => {
  const persisted = [
    { type: "tool_start", callId: "old", tool: "read", input: { path: "README.md" }, turnIndex: 1 },
    { type: "tool_result", callId: "old", tool: "read", result: "saved result", turnIndex: 1 },
    { type: "tool_start", callId: "current", tool: "grep", input: { query: "todo" }, turnIndex: 2 },
  ];
  const live = [
    { type: "tool_start", callId: "current", tool: "grep", input: { query: "todo" }, turnIndex: 2 },
    { type: "tool_result", callId: "current", tool: "grep", result: "live result", turnIndex: 2 },
  ];
  const combined = combinePersistedAndLiveToolEvents(persisted, live, {
    preferPersistedOutcomes: false,
  });

  expect(combined.filter((event) => event.type === "tool_start" && event.callId === "current"))
    .toHaveLength(1);
  expect(mergeToolLifecycleEvents(combined).map((event) => [event.callId, event.result])).toEqual([
    ["old", "saved result"],
    ["current", "live result"],
  ]);
});

test("does not hide a current tool call when a provider reuses a call id from an older turn", () => {
  const persisted = [
    { type: "tool_start", callId: "call_0", tool: "read", input: { path: "first.txt" }, turnIndex: 1 },
    { type: "tool_result", callId: "call_0", tool: "read", input: { path: "first.txt" }, result: "first", turnIndex: 1 },
  ];
  const live = [
    { type: "tool_start", callId: "call_0", tool: "read", input: { path: "second.txt" }, turnIndex: 2 },
    { type: "tool_result", callId: "call_0", tool: "read", input: { path: "second.txt" }, result: "second", turnIndex: 2 },
  ];

  const combined = combinePersistedAndLiveToolEvents(persisted, live, {
    preferPersistedOutcomes: false,
  });

  expect(mergeToolLifecycleEvents(combined).map((event) => [event.callId, event.result])).toEqual([
    ["call_0", "first"],
    ["call_0", "second"],
  ]);
});

test("uses completed transcript outcomes when provider rewrites tool call ids", () => {
  const persisted = [
    {
      type: "tool_start",
      callId: "saved-read",
      tool: "read",
      input: { path: ".alma-snapshots/history.json" },
      turnIndex: 7,
    },
    {
      type: "tool_result",
      callId: "saved-read",
      tool: "read",
      input: { path: ".alma-snapshots/history.json" },
      result: "three entries",
      turnIndex: 7,
    },
  ];
  const live = [
    {
      type: "tool_start",
      callId: "stream-read",
      tool: "read",
      input: { path: ".alma-snapshots/history.json" },
    },
    {
      type: "tool_result",
      callId: "stream-read",
      tool: "read",
      input: { path: ".alma-snapshots/history.json" },
      result: "app restarted before execution",
      isError: true,
    },
    {
      type: "tool_result",
      callId: "new-call",
      tool: "read",
      input: { path: "another-file.json" },
      result: "not represented in the transcript",
      isError: true,
    },
  ];

  const combined = combinePersistedAndLiveToolEvents(persisted, live, {
    preferPersistedOutcomes: true,
  });
  const rows = mergeToolLifecycleEvents(combined);
  expect(rows.map((event) => [event.callId, event.isError, event.result])).toEqual([
    ["saved-read", undefined, "three entries"],
    ["new-call", true, "not represented in the transcript"],
  ]);
});

test("does not reconcile live tool calls against an older turn while a run is active", () => {
  const persisted = [{
    type: "tool_result",
    callId: "old-read",
    tool: "read",
    input: { path: "README.md" },
    result: "old output",
    turnIndex: 4,
  }];
  const live = [{
    type: "tool_result",
    callId: "current-read",
    tool: "read",
    input: { path: "README.md" },
    result: "current failure",
    isError: true,
  }];

  expect(filterPersistedToolDuplicates(persisted, live, {
    preferPersistedOutcomes: false,
  })).toEqual(live);
});

test("uses saved outcomes for duplicates and preserves unmatched live tool events after a run ends", () => {
  const persisted = [
    {
      type: "tool_start",
      callId: "saved-call",
      tool: "read",
      input: { path: "config.json" },
      turnIndex: 3,
    },
    {
      type: "tool_result",
      callId: "saved-call",
      tool: "read",
      input: { path: "config.json" },
      result: "{}",
      turnIndex: 3,
    },
  ];
  const live = [
    {
      type: "tool_start",
      callId: "stale-call",
      tool: "read",
      input: { path: "other.json" },
    },
    {
      type: "tool_result",
      callId: "stale-call",
      tool: "read",
      input: { path: "other.json" },
      result: "Tool call not executed: the app restarted before it completed.",
      isError: true,
    },
    { type: "done" },
  ];

  const combined = combinePersistedAndLiveToolEvents(persisted, live, {
    preferPersistedOutcomes: true,
  });
  expect(mergeToolLifecycleEvents(combined).filter((event) =>
    event.type === "tool_result").map((event) => [event.callId, event.result, event.isError])).toEqual([
    ["saved-call", "{}", undefined],
    ["stale-call", "Tool call not executed: the app restarted before it completed.", true],
  ]);
  expect(combined).toContainEqual({ type: "done" });
});

test("keeps unmatched live tool events while a run is active", () => {
  const live = [{
    type: "tool_result",
    callId: "current-call",
    tool: "read",
    input: { path: "config.json" },
    result: "in progress result",
  }];
  expect(combinePersistedAndLiveToolEvents([], live, {
    preferPersistedOutcomes: false,
  })).toEqual(live);
});

test("does not deduplicate identical tool signatures across different turns", () => {
  const persisted = [
    { type: "tool_start", callId: "old-call", tool: "read", input: { path: "README.md" }, turnIndex: 1 },
    { type: "tool_result", callId: "old-call", tool: "read", input: { path: "README.md" }, result: "old", turnIndex: 1 },
  ];
  const live = [
    { type: "tool_start", callId: "new-call", tool: "read", input: { path: "README.md" }, turnIndex: 2 },
    { type: "tool_result", callId: "new-call", tool: "read", input: { path: "README.md" }, result: "new", turnIndex: 2 },
  ];

  expect(mergeToolLifecycleEvents(combinePersistedAndLiveToolEvents(persisted, live, {
    preferPersistedOutcomes: true,
  })).map((event) => [event.callId, event.result])).toEqual([
    ["old-call", "old"],
    ["new-call", "new"],
  ]);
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

test("preserves the first streamed reasoning timestamp for chronological chat placement", () => {
  expect(mergeToolLifecycleEvents([
    { type: "reasoning_delta", text: "Thinking ", receivedAt: "2026-12-15T10:00:00.000Z", turnIndex: 2 },
    { type: "reasoning_delta", text: "first.", receivedAt: "2026-12-15T10:00:01.000Z", turnIndex: 2 },
    { type: "tool_start", callId: "lookup", tool: "web_search", receivedAt: "2026-12-15T10:00:02.000Z", turnIndex: 2 },
    { type: "text_delta", text: "Answer.", receivedAt: "2026-12-15T10:00:03.000Z", turnIndex: 2 },
  ])).toMatchObject([
    { type: "assistant_reasoning_stream", text: "Thinking first.", receivedAt: "2026-12-15T10:00:00.000Z", turnIndex: 2 },
    { type: "tool_start", callId: "lookup", receivedAt: "2026-12-15T10:00:02.000Z", turnIndex: 2 },
    { type: "assistant_stream", text: "Answer.", receivedAt: "2026-12-15T10:00:03.000Z", turnIndex: 2 },
  ]);
});

test("does not render a streamed assistant reply again after it is persisted", () => {
  const events = [
    { type: "assistant_stream", text: "I read .gitignore. It contains:\\n\\n.alma-snapshots", streaming: false },
    { type: "assistant_stream", text: "A distinct current answer.", streaming: false },
  ];
  expect(removePersistedAssistantDuplicates([
    { role: "user", content: "Read the file." },
    { role: "assistant", content: "I read .gitignore. It contains:\\n\\n.alma-snapshots" },
  ], events)).toEqual([events[1]!]);
});

test("does not render persisted reasoning twice after the assistant turn is saved", () => {
  const reasoning = { type: "assistant_reasoning_stream", text: "Check the coordinates.", streaming: false };
  const reply = { type: "assistant_stream", text: "The coordinates are invalid.", streaming: false };
  expect(removePersistedAssistantDuplicates([
    { role: "user", content: "Find this place." },
    { role: "assistant", content: "The coordinates are invalid.", reasoning: "Check the coordinates." },
  ], [reasoning, reply])).toEqual([]);
});

test("marks a tool with no result as failed when the run ends", () => {
  const rows = mergeToolLifecycleEvents([
    { type: "tool_start", callId: "pending", tool: "list_dir", input: { path: "." } },
    { type: "done", receivedAt: 200 },
  ]);
  expect(rows[0]).toMatchObject({
    type: "tool_result",
    callId: "pending",
    isError: true,
    interrupted: true,
    finishedAt: 200,
  });
});

test("closes a persisted tool start when rendering an idle recovered session", () => {
  const rows = mergeToolLifecycleEvents([
    { type: "tool_start", callId: "recovered", tool: "read", input: { path: "README.md" } },
  ], { closeUnfinished: true });
  expect(rows[0]).toMatchObject({
    type: "tool_result",
    callId: "recovered",
    isError: true,
    interrupted: true,
    result: "No tool result was recorded before this run ended or the session was reopened.",
  });
});

test("closes trailing streaming reasoning and deduplicates persisted reasoning across earlier turns", () => {
  const merged = mergeToolLifecycleEvents([
    { type: "reasoning_delta", text: "Earlier turn thought", turnIndex: 1 },
  ], { closeUnfinished: true });
  expect(merged[0]).toMatchObject({
    type: "assistant_reasoning_stream",
    text: "Earlier turn thought",
    streaming: false,
    turnIndex: 1,
  });

  const filtered = removePersistedAssistantDuplicates([
    { role: "user", content: "Turn 1" },
    {
      role: "assistant",
      content: "",
      reasoning: "Earlier turn thought",
    },
    { role: "tool", content: "aborted" },
    { role: "user", content: "Continue" },
  ], [
    ...merged,
    { type: "assistant_reasoning_stream", text: "Turn 2 thought", streaming: false, turnIndex: 2 },
  ]);

  expect(filtered).toEqual([
    { type: "assistant_reasoning_stream", text: "Turn 2 thought", streaming: false, turnIndex: 2 },
  ]);
});

test("keeps latest live streaming reasoning after persisted tool calls without merging earlier thoughts", () => {
  const persisted = [
    { type: "tool_result", callId: "c1", tool: "run_command", input: { command: "ls" }, receivedAt: "2026-12-27T08:00:02.000Z", turnIndex: 1 },
  ];
  const live = [
    { type: "reasoning_delta", text: "First thought", receivedAt: "2026-12-27T08:00:00.000Z", turnIndex: 1 },
    { type: "tool_start", callId: "c1", tool: "run_command", input: { command: "ls" }, receivedAt: "2026-12-27T08:00:01.000Z", turnIndex: 1 },
    { type: "tool_result", callId: "c1", tool: "run_command", input: { command: "ls" }, receivedAt: "2026-12-27T08:00:02.000Z", turnIndex: 1 },
    { type: "reasoning_delta", text: "Second thought", receivedAt: "2026-12-27T08:00:03.000Z", turnIndex: 1 },
  ];
  const mergedLive = mergeToolLifecycleEvents(live);
  const result = removePersistedAssistantDuplicates(
    [
      { role: "user", content: "Inspect" },
      { role: "assistant", content: "", reasoning: "First thought", metadata: { toolCalls: [{ id: "c1", name: "run_command", arguments: "{}" }] } },
    ],
    mergeToolLifecycleEvents(
      combinePersistedAndLiveToolEvents(persisted, mergedLive, { preferPersistedOutcomes: false }),
      { closeUnfinished: false },
    ),
  );
  expect(result).toEqual([
    { type: "tool_result", callId: "c1", tool: "run_command", input: { command: "ls" }, receivedAt: "2026-12-27T08:00:02.000Z", turnIndex: 1 },
    { type: "assistant_reasoning_stream", text: "Second thought", streaming: true, receivedAt: "2026-12-27T08:00:03.000Z", turnIndex: 1 },
  ]);
});

test("folds live compaction start and end events by compaction id and keeps them outside tool activity", () => {
  const mergedRunning = mergeToolLifecycleEvents([
    { type: "compaction_started", id: "cmp-1", receivedAt: 1000, turnIndex: 1 },
    { type: "tool_result", callId: "t1", tool: "read", receivedAt: 1200, turnIndex: 1 },
  ]);
  expect(mergedRunning[0]).toMatchObject({
    type: "compaction",
    id: "cmp-1",
    status: "running",
    startedAt: 1000,
    turnIndex: 1,
  });

  const mergedCompleted = mergeToolLifecycleEvents([
    { type: "compaction_started", id: "cmp-1", receivedAt: 1000, turnIndex: 1 },
    { type: "compaction_completed", id: "cmp-1", receivedAt: 1150, turnIndex: 1 },
    { type: "tool_result", callId: "t1", tool: "read", receivedAt: 1200, turnIndex: 1 },
  ]);
  expect(mergedCompleted).toHaveLength(2);
  expect(mergedCompleted[0]).toMatchObject({
    type: "compaction",
    id: "cmp-1",
    status: "completed",
    startedAt: 1000,
    finishedAt: 1150,
  });

  const grouped = groupToolActivityEvents(mergedCompleted);
  expect(grouped.map((item) => item.kind)).toEqual(["event", "activity"]);
  expect(grouped[0]).toMatchObject({
    kind: "event",
    event: { type: "compaction", id: "cmp-1", status: "completed" },
  });
});

test("folds compaction_failed and deduplicates persisted terminal compactions against live events", () => {
  const failed = mergeToolLifecycleEvents([
    { type: "compaction_started", id: "cmp-err", receivedAt: 1000 },
    { type: "compaction_failed", id: "cmp-err", error: "network", receivedAt: 1100 },
  ]);
  expect(failed).toEqual([
    expect.objectContaining({
      type: "compaction",
      id: "cmp-err",
      status: "failed",
      startedAt: 1000,
      finishedAt: 1100,
    }),
  ]);

  const combined = combinePersistedAndLiveToolEvents(
    [{ type: "compaction", id: "cmp-1", status: "completed", receivedAt: 1000 }],
    [
      { type: "compaction", id: "cmp-1", status: "completed", receivedAt: 1000 },
      { type: "compaction", id: "cmp-2", status: "running", receivedAt: 2000 },
    ],
  );
  expect(combined).toHaveLength(2);
  expect(combined.map((event) => event.id)).toEqual(["cmp-1", "cmp-2"]);

  const kernelShaped = mergeToolLifecycleEvents([
    { type: "compaction_started", compactionId: "cmp-k1", phase: "overflow", providerId: "anthropic", model: "anthropic/claude-sonnet", receivedAt: 3000 },
    { type: "compaction_completed", compactionId: "cmp-k1", phase: "overflow", status: "completed", mode: "summary", receivedAt: 3400 },
  ]);
  expect(kernelShaped).toHaveLength(1);
  expect(kernelShaped[0]).toMatchObject({
    type: "compaction",
    id: "cmp-k1",
    status: "completed",
    startedAt: 3000,
    finishedAt: 3400,
  });
});
