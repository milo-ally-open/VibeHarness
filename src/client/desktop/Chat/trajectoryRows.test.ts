import { expect, test } from "bun:test";
import { buildTrajectoryRows } from "./trajectoryRows.js";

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

test("keeps unfinished calls running and marks tool and loop errors", () => {
  const rows = buildTrajectoryRows([
    { type: "tool_start", callId: "write-1", tool: "write", input: {}, receivedAt: 300 },
    { type: "tool_start", callId: "exec-1", tool: "exec", input: {}, receivedAt: 310 },
    { type: "tool_result", callId: "exec-1", isError: true, result: "denied", receivedAt: 340 },
    { type: "error", error: { message: "aborted" }, receivedAt: 350 },
  ]);

  expect(rows.map((row) => [row.label, row.status])).toEqual([
    ["write", "running"],
    ["exec", "failed"],
    ["运行错误", "failed"],
  ]);
  expect(rows[0]?.durationMs).toBeUndefined();
  expect(rows[1]?.durationMs).toBe(30);
});
