import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { latestPlanProgress } from "./planProgressPanel.js";
import { PlanProgressPanel, PlanReviewPanel } from "./planProgressPanel.js";

test("uses the latest successful update_plan checklist and ignores failed updates", () => {
  const progress = latestPlanProgress([
    {
      type: "tool_result",
      tool: "update_plan",
      input: { steps: [{ title: "Old", status: "completed" }] },
    },
    {
      type: "tool_result",
      tool: "update_plan",
      isError: true,
      input: { steps: [{ title: "Failed", status: "in_progress" }] },
    },
    {
      type: "tool_result",
      tool: "update_plan",
      input: {
        steps: [
          { title: " Inspect files ", status: "completed" },
          { title: "Implement", status: "in_progress" },
          { title: "Ignore malformed row", status: "unknown" },
          { title: "   ", status: "pending" },
        ],
        explanation: "  Verify the changed files.  ",
      },
    },
  ]);

  expect(progress).toEqual({
    steps: [
      { title: "Inspect files", status: "completed" },
      { title: "Implement", status: "in_progress" },
    ],
    explanation: "Verify the changed files.",
  });
});

test("returns no checklist when the session has no valid plan update", () => {
  expect(latestPlanProgress([
    { type: "tool_result", tool: "read_file", input: { steps: [{ title: "Read", status: "completed" }] } },
    { type: "tool_result", tool: "update_plan", isError: true, input: { steps: [{ title: "Failed", status: "pending" }] } },
    { type: "tool_result", tool: "update_plan", input: { steps: [null, { title: "Bad status", status: "unknown" }] } },
  ])).toBeNull();
});

test("explains that plan-mode content is in the final chat reply without duplicating it", () => {
  const markup = renderToStaticMarkup(createElement(PlanProgressPanel, {
    progress: null,
    mode: "plan",
    onOpenPlanReply: () => undefined,
  }));

  expect(markup).toContain("计划已在聊天回复中");
  expect(markup).toContain("完整计划直接放在助手的最终回复中");
  expect(markup).toContain("不会重复显示一份");
  expect(markup).toContain("定位最终回复");
});

test("explains that goal-mode execution steps appear after update_plan", () => {
  const markup = renderToStaticMarkup(createElement(PlanProgressPanel, {
    progress: null,
    mode: "goal",
  }));

  expect(markup).toContain("当前会话还没有执行清单");
  expect(markup).toContain("调用 update_plan 后显示在这里");
});

test("plan mode never replaces the final-reply link with an older goal checklist", () => {
  const markup = renderToStaticMarkup(createElement(PlanProgressPanel, {
    progress: { steps: [{ title: "Old goal step", status: "completed" }] },
    mode: "plan",
    onOpenPlanReply: () => undefined,
  }));

  expect(markup).toContain("计划已在聊天回复中");
  expect(markup).toContain("定位最终回复");
  expect(markup).not.toContain("Old goal step");
});

test("plan review exposes editing and hands the reviewed plan to execution", () => {
  const reviewMarkup = renderToStaticMarkup(createElement(PlanReviewPanel, {
    plan: "# Reviewed plan\n\n- Keep the original session intact.",
    progress: null,
    renderPlanContent: (plan) => createElement("article", null, plan),
    onPlanChange: () => undefined,
    onImplement: () => undefined,
  }));
  expect(reviewMarkup).toContain("修改计划");
  expect(reviewMarkup).toContain("接受并实施");
  expect(reviewMarkup).toContain("Reviewed plan");
  expect(reviewMarkup).toContain("Keep the original session intact.");
});
