import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalDialog } from "./approvalDialog.js";

test("renders an actionable child Agent approval with scope, workspace, and risk", () => {
  const markup = renderToStaticMarkup(<ApprovalDialog
    approval={{
      approvalId: "approval-child",
      tool: "write",
      arguments: { path: "src/output.ts" },
      sourceSessionId: "child-session",
      sessionId: "parent-session",
      risk: { level: "high", categories: ["remote_exec"], reasons: ["Writes a workspace file"] },
    }}
    workspaceLabel="Alma"
    queueCount={2}
    onDecide={() => undefined}
  />);

  expect(markup).toContain('role="alertdialog"');
  expect(markup).toContain("子 Agent 正在等待此操作的权限决定。");
  expect(markup).toContain("工作区：Alma");
  expect(markup).toContain("Writes a workspace file");
  expect(markup).toContain("还有 1 项权限请求等待处理。");
  expect(markup).toContain("允许一次");
  expect(markup).toContain("拒绝");
});

test("renders edited content and disables decisions while the request is resolving", () => {
  const markup = renderToStaticMarkup(<ApprovalDialog
    approval={{
      approvalId: "approval-file",
      tool: "write",
      arguments: {},
      preview: "- old\n+ new",
      remember: { kind: "command-exact", value: "format files" },
    }}
    workspaceLabel="VibeHarness"
    queueCount={1}
    disabled
    error="The approval could not be saved."
    onDecide={() => undefined}
  />);

  expect(markup).toContain("approval-diff__removed");
  expect(markup).toContain("approval-diff__added");
  expect(markup).toContain("The approval could not be saved.");
  expect(markup).toContain("记住此命令");
  expect(markup.match(/disabled=""/g)).toHaveLength(3);
});
