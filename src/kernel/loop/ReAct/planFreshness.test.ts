import { expect, test } from "bun:test";
import type { ConversationMessage, ModelToolCall } from "@vibeharness/sdk";
import {
  planFreshnessFromMessages,
  planNudge,
  recordPlanFreshnessToolResult,
} from "./planFreshness.js";

const call = (id: string, name: string, args: unknown): ModelToolCall => ({ id, name, arguments: args });

test("rebuilds the current checklist and changes since its last successful update", () => {
  const messages: ConversationMessage[] = [
    { role: "assistant", content: "", toolCalls: [call("p1", "update_plan", {
      steps: [
        { title: "Inspect", status: "completed" },
        { title: "Implement", status: "in_progress" },
      ],
    })] },
    { role: "tool", name: "update_plan", toolCallId: "p1", content: "Plan updated." },
    { role: "assistant", content: "", toolCalls: [call("w1", "write", {})] },
    { role: "tool", name: "write", toolCallId: "w1", content: "Updated file." },
    { role: "assistant", content: "", toolCalls: [call("m1", "multi_edit", {})] },
    { role: "tool", name: "multi_edit", toolCallId: "m1", content: "multi_edit: 3 files updated" },
  ];
  const state = planFreshnessFromMessages(messages);

  expect(state).toMatchObject({
    hasPlan: true,
    hasOpenSteps: true,
    mutationsSincePlanCheck: 4,
  });
  expect(planNudge(state)).toEqual({ kind: "update" });
  expect(planNudge(state)).toBeUndefined();
});

test("does not nudge on reads or failed writes, and only creates a checklist once", () => {
  const state = planFreshnessFromMessages([
    { role: "tool", name: "read", content: "Read file." },
    { role: "tool", name: "write", content: "failed", isError: true },
  ]);
  expect(planNudge(state)).toBeUndefined();

  recordPlanFreshnessToolResult(state, call("w1", "write", {}), {
    content: "Wrote file.",
    fileChanges: [{ path: "src/a.ts", operation: "write_file" }],
  });
  expect(planNudge(state)).toEqual({ kind: "create" });
  expect(planNudge(state)).toBeUndefined();
});

test("a successful plan update resets mutation freshness; completed plans are quiet", () => {
  const state = planFreshnessFromMessages([]);
  recordPlanFreshnessToolResult(state, call("w1", "write", {}), {
    content: "Wrote files.",
    fileChanges: [
      { path: "a.ts", operation: "write_file" },
      { path: "b.ts", operation: "edit_file" },
    ],
  });
  expect(state.mutationsSincePlanCheck).toBe(2);
  recordPlanFreshnessToolResult(state, call("p1", "update_plan", {
    steps: [{ title: "Done", status: "completed" }],
  }), { content: "Plan updated." });
  expect(state).toMatchObject({ mutationsSincePlanCheck: 0, hasPlan: true, hasOpenSteps: false });
  expect(planNudge(state)).toBeUndefined();
});

test("a latest successful plan update supersedes older plans and mutations", () => {
  const messages: ConversationMessage[] = [
    { role: "assistant", content: "", toolCalls: [call("p1", "update_plan", {
      steps: [{ title: "Old", status: "in_progress" }],
    })] },
    { role: "tool", name: "update_plan", toolCallId: "p1", content: "Plan updated." },
    { role: "tool", name: "write", content: "Updated." },
    { role: "assistant", content: "", toolCalls: [call("p2", "update_plan", {
      steps: [{ title: "Done", status: "completed" }],
    })] },
    { role: "tool", name: "update_plan", toolCallId: "p2", content: "Plan updated." },
  ];
  expect(planFreshnessFromMessages(messages)).toMatchObject({
    hasPlan: true,
    hasOpenSteps: false,
    mutationsSincePlanCheck: 0,
  });
});
