import { expect, test } from "bun:test";
import {
  buildPersistedTrajectoryRows,
  buildTrajectoryRows,
  matchesTrajectoryQuery,
} from "./trajectoryRows.js";

test("builds live model and tool rows with elapsed tool time", () => {
  const rows = buildTrajectoryRows([
    { type: "reasoning_delta", text: "Checking the file", receivedAt: 100 },
    { type: "tool_start", callId: "read-1", tool: "read", input: { path: "src/main.ts" }, receivedAt: 120 },
    { type: "tool_result", callId: "read-1", result: "file contents", receivedAt: 245 },
    { type: "text_delta", text: "Done.", receivedAt: 260 },
  ]);

  expect(rows.map(({ lane, label, status }) => ({ lane, label, status }))).toEqual([
    { lane: "model", label: "思考", status: "complete" },
    { lane: "tool", label: "read", status: "complete" },
    { lane: "model", label: "模型输出", status: "complete" },
  ]);
  expect(rows[1]?.summary).toBe("src/main.ts");
  expect(rows[1]?.durationMs).toBe(125);
});

test("does not expose internal ReAct iterations as a phantom trajectory turn", () => {
  const rows = buildTrajectoryRows([
    { type: "tool_start", callId: "read-1", tool: "read", input: { path: "write-test.txt" } },
    { type: "tool_result", callId: "read-1", result: "contents" },
    { type: "iteration", iteration: 1 },
    { type: "iteration", iteration: 2 },
    { type: "done" },
  ]);

  expect(rows.map((row) => row.label)).toEqual(["read", "本轮完成"]);
});

test("shows provider retry progress and recovery in the trajectory", () => {
  const rows = buildTrajectoryRows([
    {
      type: "provider_retry",
      phase: "started",
      attempt: 2,
      maxAttempts: 5,
      delayMs: 2_000,
    },
    {
      type: "provider_retry",
      phase: "recovered",
      attempt: 2,
      maxAttempts: 5,
    },
  ]);

  expect(rows.map(({ label, status }) => [label, status])).toEqual([
    ["模型重连", "running"],
    ["模型重连", "complete"],
  ]);
});

test("attributes streamed file change statistics to the originating tool call", () => {
  const [row] = buildTrajectoryRows([
    { type: "tool_start", callId: "edit-1", tool: "edit", input: { path: "src/main.ts" } },
    {
      type: "file_changed",
      callId: "edit-1",
      path: "src/main.ts",
      operation: "edit_file",
      added: 2,
      removed: 1,
    },
    { type: "tool_result", callId: "edit-1", result: "Updated." },
  ]);

  expect(row?.event.callId).toBe("edit-1");
  expect(row?.summary).toBe("1 个文件 · +2 / -1 行");
  expect(row?.event.fileChanges).toEqual([{
    path: "src/main.ts",
    operation: "edit_file",
    added: 2,
    removed: 1,
  }]);
});

test("filters trajectory rows by tool, arguments, results, and file paths", () => {
  const [row] = buildTrajectoryRows([
    { type: "tool_start", callId: "read-1", tool: "read", input: { path: "src/main.ts" } },
    {
      type: "tool_result",
      callId: "read-1",
      result: "export const answer = 42;",
    },
  ]);

  expect(matchesTrajectoryQuery(row!, "READ")).toBe(true);
  expect(matchesTrajectoryQuery(row!, "src/main.ts")).toBe(true);
  expect(matchesTrajectoryQuery(row!, "answer = 42")).toBe(true);
  expect(matchesTrajectoryQuery(row!, "no matching text")).toBe(false);
  expect(matchesTrajectoryQuery(row!, "  ")).toBe(true);
});

test("closes unfinished calls when a run errors and marks tool and loop errors", () => {
  const rows = buildTrajectoryRows([
    { type: "tool_start", callId: "write-1", tool: "write", input: {}, receivedAt: 300 },
    { type: "tool_start", callId: "exec-1", tool: "exec", input: {}, receivedAt: 310 },
    { type: "tool_result", callId: "exec-1", isError: true, result: "denied", receivedAt: 340 },
    { type: "error", error: { message: "aborted" }, receivedAt: 350 },
  ]);

  expect(rows.map((row) => [row.label, row.status])).toEqual([
    ["write", "failed"],
    ["exec", "failed"],
    ["运行错误", "failed"],
  ]);
  expect(rows[0]?.durationMs).toBe(50);
  expect(rows[0]?.event).toMatchObject({ interrupted: true, isError: true });
  expect(rows[1]?.durationMs).toBe(30);
});

test("rebuilds user, reasoning, assistant, and tool rows from saved conversation messages", () => {
  const rows = buildPersistedTrajectoryRows([
    { role: "user", content: "Inspect the parser" },
    {
      role: "assistant",
      content: "",
      reasoning: "I will inspect the source first.",
      toolCalls: [{ id: "read-1", name: "read", arguments: { path: "src/parser.ts" } }],
    },
    {
      role: "tool",
      name: "read",
      toolCallId: "read-1",
      content: "export function parse() {}",
    },
    { role: "assistant", content: "The parser is small." },
  ], [{
    runId: "turn-1",
    startedAt: "2026-12-14T10:00:00.000Z",
    endedAt: "2026-12-14T10:00:04.250Z",
    status: "completed",
  }]);

  expect(rows.map(({ lane, label, status }) => ({ lane, label, status }))).toEqual([
    { lane: "input", label: "用户输入", status: "info" },
    { lane: "model", label: "思考", status: "complete" },
    { lane: "tool", label: "read", status: "complete" },
    { lane: "model", label: "模型输出", status: "complete" },
  ]);
  expect(rows[2]?.summary).toBe("src/parser.ts");
  expect(rows[2]?.event.result).toBe("export function parse() {}");
  expect(rows[2]?.turnIndex).toBe(1);
  expect(rows[2]?.turnStatus).toBe("completed");
  expect(rows[2]?.turnDurationMs).toBe(4250);
});

test("restores labeled document previews from saved read results", () => {
  const images = [{ mimeType: "image/jpeg", data: "aW1hZ2U=", label: "PDF page 3" }];
  const rows = buildPersistedTrajectoryRows([
    { role: "user", content: "Read the diagram" },
    { role: "assistant", content: "", toolCalls: [{ id: "read-1", name: "read", arguments: { path: "diagram.pdf" } }] },
    { role: "tool", name: "read", toolCallId: "read-1", content: "Page 3", images },
  ]);
  expect(rows.find((row) => row.lane === "tool")?.event.images).toEqual(images);
});

test("keeps later user rounds separate when an older session has no complete turn journal", () => {
  const rows = buildPersistedTrajectoryRows([
    { role: "user", content: "First request" },
    { role: "assistant", content: "First answer" },
    { role: "user", content: "Second request" },
    {
      role: "assistant",
      content: "",
      reasoning: "Check the second request.",
      toolCalls: [{ id: "second-tool", name: "read", arguments: { path: "second.txt" } }],
    },
    { role: "tool", name: "read", toolCallId: "second-tool", content: "second result" },
    { role: "assistant", content: "Second answer" },
    { role: "user", content: "Third request" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "third-tool", name: "grep", arguments: { pattern: "third" } }],
    },
    { role: "tool", name: "grep", toolCallId: "third-tool", content: "third result" },
    { role: "assistant", content: "Third answer" },
  ], [{
    runId: "only-recent-journal-entry",
    startedAt: "2026-12-14T10:00:00.000Z",
    endedAt: "2026-12-14T10:00:04.000Z",
    status: "completed",
  }]);

  expect(rows.filter((row) => row.lane === "input").map((row) => row.turnIndex)).toEqual([1, 2, 3]);
  expect(rows.find((row) => row.event.callId === "second-tool" && row.lane === "tool")?.turnIndex).toBe(2);
  expect(rows.find((row) => row.event.callId === "third-tool" && row.lane === "tool")?.turnIndex).toBe(3);
});

test("uses message turns for saved activity when the session has no turn journal", () => {
  const rows = buildPersistedTrajectoryRows([
    { role: "user", content: "First" },
    { role: "assistant", content: "First answer" },
    { role: "user", content: "Second" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "legacy-tool", name: "read", arguments: { path: "legacy.txt" } }],
    },
    { role: "tool", name: "read", toolCallId: "legacy-tool", content: "contents" },
    { role: "assistant", content: "Second answer" },
  ]);

  expect(rows.find((row) => row.event.callId === "legacy-tool" && row.lane === "tool")?.turnIndex).toBe(2);
});

test("places compaction and workspace checkpoints in their journal turns", () => {
  const turns = [
    {
      runId: "turn-1",
      startedAt: "2026-12-14T10:00:00.000Z",
      endedAt: "2026-12-14T10:00:08.000Z",
      status: "completed" as const,
    },
    {
      runId: "turn-2",
      startedAt: "2026-12-14T10:01:00.000Z",
      endedAt: "2026-12-14T10:01:05.000Z",
      status: "completed" as const,
    },
  ];
  const rows = buildPersistedTrajectoryRows([
    { role: "user", content: "First turn" },
    { role: "assistant", content: "Compacted answer" },
    { role: "user", content: "Second turn" },
  ], turns, {
    compactions: [{
      id: "compact-1",
      startedAt: "2026-12-14T10:00:03.000Z",
      endedAt: "2026-12-14T10:00:04.200Z",
      providerId: "openai",
      mode: "provider",
      status: "completed",
    }],
    checkpoints: [{
      id: "checkpoint-2",
      runId: "turn-2",
      createdAt: "2026-12-14T10:01:01.000Z",
      status: "complete",
      files: [
        { path: "src/main.ts", restorable: true, changed: true, added: 3, removed: 1 },
        { path: "src/unchanged.ts", restorable: true, changed: false, added: 0, removed: 0 },
      ],
    }],
  });

  const compaction = rows.find((row) => row.label === "上下文压缩");
  const checkpoint = rows.find((row) => row.label === "文件检查点");
  expect(compaction).toMatchObject({
    turnIndex: 1,
    status: "complete",
    durationMs: 1200,
    summary: "服务商原生压缩",
  });
  expect(checkpoint).toMatchObject({
    turnIndex: 2,
    status: "complete",
    summary: "1 个文件检查点 · +3 / -1 行",
  });
  expect((checkpoint?.event.files as unknown[])).toHaveLength(1);
});

test("keeps an unfinished journal compaction visibly running", () => {
  const [row] = buildPersistedTrajectoryRows([], [{
    runId: "turn-live",
    startedAt: "2026-12-14T10:00:00.000Z",
  }], {
    compactions: [{
      id: "compact-live",
      startedAt: "2026-12-14T10:00:02.000Z",
      providerId: "openai",
    }],
  });

  expect(row).toMatchObject({
    label: "上下文压缩",
    status: "running",
    turnIndex: 1,
    summary: "压缩记录",
  });
});

test("reconstructs an interrupted tool call from the saved transcript and turn journal", () => {
  const rows = buildPersistedTrajectoryRows([
    { role: "user", content: "Read AGENTS.md" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "read-interrupted", name: "read", arguments: { path: "AGENTS.md" } }],
    },
  ], [{
    runId: "run-interrupted",
    startedAt: "2026-12-14T10:00:00.000Z",
    endedAt: "2026-12-14T10:00:04.000Z",
    status: "interrupted",
    error: "Agent server exited before the read completed.",
  }]);

  expect(rows.map(({ label, status }) => [label, status])).toEqual([
    ["用户输入", "info"],
    ["read", "running"],
    ["回合中断", "info"],
  ]);
  expect(rows[1]?.turnStatus).toBe("interrupted");
  expect(rows[2]?.summary).toBe("Agent server exited before the read completed.");
});

test("replays timestamped compactions and checkpoints between their surrounding messages", () => {
  const rows = buildPersistedTrajectoryRows([
    { role: "user", content: "Inspect these files.", createdAt: "2026-12-14T10:00:00.000Z" },
    {
      role: "assistant",
      content: "",
      createdAt: "2026-12-14T10:00:03.000Z",
      toolCalls: [{ id: "read-1", name: "read", arguments: { path: "src/main.ts" } }],
    },
    {
      role: "tool",
      name: "read",
      toolCallId: "read-1",
      content: "export {};",
      createdAt: "2026-12-14T10:00:05.000Z",
    },
    { role: "assistant", content: "Done.", createdAt: "2026-12-14T10:00:07.000Z" },
  ], [{
    runId: "run-1",
    startedAt: "2026-12-14T10:00:00.000Z",
    endedAt: "2026-12-14T10:00:08.000Z",
    status: "completed",
  }], {
    compactions: [{
      id: "compact-1",
      startedAt: "2026-12-14T10:00:02.000Z",
      endedAt: "2026-12-14T10:00:02.500Z",
      providerId: "openai",
      status: "completed",
    }],
    checkpoints: [{
      id: "checkpoint-1",
      runId: "run-1",
      createdAt: "2026-12-14T10:00:04.000Z",
      status: "complete",
      files: [{ path: "src/main.ts", restorable: true, changed: true }],
    }],
  });

  expect(rows.map((row) => row.label)).toEqual([
    "用户输入",
    "上下文压缩",
    "read",
    "文件检查点",
    "模型输出",
  ]);
});

test("assigns turnIndex 0 to leading non-user messages so user turns keep 1-based alignment", () => {
  const rows = buildPersistedTrajectoryRows([
    { role: "assistant", content: "Tail fragment", createdAt: "2026-12-26T08:00:00.000Z" },
    { role: "tool", name: "read", toolCallId: "old-1", content: "ok", createdAt: "2026-12-26T08:00:01.000Z" },
    { role: "user", content: "Turn 1", createdAt: "2026-12-26T08:01:00.000Z" },
    { role: "assistant", content: "Reply 1", createdAt: "2026-12-26T08:01:02.000Z" },
    { role: "user", content: "Turn 2", createdAt: "2026-12-26T08:02:00.000Z" },
  ], [
    {
      runId: "run-1",
      startedAt: "2026-12-26T08:01:00.000Z",
      endedAt: "2026-12-26T08:01:03.000Z",
      status: "completed",
    },
    {
      runId: "run-2",
      startedAt: "2026-12-26T08:02:00.000Z",
      endedAt: "2026-12-26T08:02:05.000Z",
      status: "interrupted",
    },
  ]);

  expect(rows.filter((row) => row.label === "模型输出" || row.label === "用户输入" || row.label === "回合中断")
    .map((row) => [row.turnIndex, row.label])).toEqual([
    [0, "模型输出"],
    [1, "用户输入"],
    [1, "模型输出"],
    [2, "用户输入"],
    [2, "回合中断"],
  ]);
});
