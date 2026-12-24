import { expect, test } from "bun:test";
import { pendingChildApprovalSessionId, selectVisibleApproval } from "./approvalSelection.js";

const sameWorkspacePath = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

test("prioritizes an approval blocking the open child conversation", () => {
  const parentApproval = { approvalId: "parent", sessionId: "parent-session", workspacePath: "E:/Alma" };
  const childApproval = {
    approvalId: "child",
    sessionId: "parent-session",
    sourceSessionId: "child-session",
    workspacePath: "E:/Alma",
  };
  const otherWorkspaceApproval = { approvalId: "other", workspacePath: "E:/Other" };

  const selected = selectVisibleApproval({
    approvals: [otherWorkspaceApproval, parentApproval, childApproval],
    workspacePath: "e:/alma",
    sessionId: "parent-session",
    childSessionId: "child-session",
    sameWorkspacePath,
  });

  expect(selected.approval?.approvalId).toBe("child");
  expect(selected.queueCount).toBe(2);
});

test("shows a child approval while its conversation is still loading", () => {
  const selected = selectVisibleApproval({
    approvals: [
      { approvalId: "older-parent", sessionId: "parent-session", sourceSessionId: "parent-session" },
      { approvalId: "child", sessionId: "parent-session", sourceSessionId: "child-session" },
    ],
    workspacePath: "E:/Alma",
    sessionId: "parent-session",
    sameWorkspacePath,
  });

  expect(selected.approval?.approvalId).toBe("child");
  expect(selected.queueCount).toBe(2);
});

test("keeps an approval in the active workspace ahead of unrelated workspace requests", () => {
  const selected = selectVisibleApproval({
    approvals: [
      { approvalId: "other", workspacePath: "E:/Other" },
      { approvalId: "current", sessionId: "current-session", workspacePath: "E:/Alma" },
    ],
    workspacePath: "E:/Alma",
    sessionId: "current-session",
    sameWorkspacePath,
  });

  expect(selected.approval?.approvalId).toBe("current");
  expect(selected.queueCount).toBe(1);
});

test("opens the child named by its pending approval without depending on a progress event", () => {
  const approvals = [
    { approvalId: "parent", sessionId: "parent-session" },
    { approvalId: "child", sessionId: "parent-session", sourceSessionId: "child-session" },
  ];

  expect(pendingChildApprovalSessionId(approvals, "parent-session")).toBe("child-session");
  expect(pendingChildApprovalSessionId(approvals, "parent-session", new Set(["child"]))).toBeUndefined();
  expect(pendingChildApprovalSessionId(approvals.slice(0, 1), "parent-session")).toBeUndefined();
});
