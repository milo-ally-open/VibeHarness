import { LuCheck, LuShieldAlert } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import type { CommandRisk } from "@vibeharness/agent";

export type ApprovalPrompt = {
  readonly approvalId: string;
  readonly tool: string;
  readonly arguments: unknown;
  readonly sourceSessionId?: string;
  readonly sessionId?: string;
  readonly workspacePath?: string;
  readonly preview?: string;
  readonly risk?: CommandRisk;
  readonly remember?: { readonly kind: "command-exact" | "command-prefix"; readonly value: string };
};

export function ApprovalDialog({
  approval,
  workspaceLabel,
  queueCount,
  error,
  disabled = false,
  onDecide,
}: {
  readonly approval: ApprovalPrompt;
  readonly workspaceLabel: string;
  readonly queueCount: number;
  readonly error?: string;
  readonly disabled?: boolean;
  readonly onDecide: (approved: boolean, remember?: boolean) => void;
}) {
  const isChildRequest = Boolean(approval.sourceSessionId
    && approval.sessionId
    && approval.sourceSessionId !== approval.sessionId);
  return <div className="mc-sesssearch-backdrop mc-approval-dialog-backdrop" role="presentation">
    <section
      className="mc-dialog mc-approval-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="mc-approval-dialog-title"
      aria-describedby="mc-approval-dialog-description"
    >
      <div className="approval-title">
        <LuShieldAlert size={18} />
        <strong id="mc-approval-dialog-title">{translate("main.approvalRequired", { tool: approval.tool })}</strong>
      </div>
      <p id="mc-approval-dialog-description" className="mc-approval-dialog__scope">
        {isChildRequest
          ? "子 Agent 正在等待此操作的权限决定。"
          : "Agent 正在等待此操作的权限决定。"}
      </p>
      <p className="mc-approval-dialog__workspace">工作区：{workspaceLabel}</p>
      {approval.risk && <div className="approval-risk">
        <strong>{translate(approval.risk.level === "high" ? "main.highRisk" : "main.sensitive")}</strong>
        <span>{approval.risk.reasons.join("；")}</span>
      </div>}
      {approval.preview
        ? <ApprovalDiff content={approval.preview} />
        : <pre>{JSON.stringify(approval.arguments, null, 2)}</pre>}
      {error && <div className="approval-error" role="alert">{error}</div>}
      {queueCount > 1 && <p className="mc-approval-dialog__queue">还有 {queueCount - 1} 项权限请求等待处理。</p>}
      <div className="approval-actions">
        <button className="btn-quiet" disabled={disabled} onClick={() => onDecide(false)}>
          {translate("main.deny")}
        </button>
        {approval.remember && <button className="btn-quiet" disabled={disabled} onClick={() => onDecide(true, true)}>
          {translate("main.rememberCommand")}
        </button>}
        <button className="btn-primary" disabled={disabled} onClick={() => onDecide(true)}>
          <LuCheck size={14} />{translate("main.allowOnce")}
        </button>
      </div>
    </section>
  </div>;
}

function ApprovalDiff({ content }: { readonly content: string }) {
  const lines = content.split("\n");
  return <pre className="approval-diff">{lines.map((line, index) => (
    <span
      className={line.startsWith("+ ")
        ? "approval-diff__added"
        : line.startsWith("- ")
          ? "approval-diff__removed"
          : undefined}
      key={`diff-${index}`}
    >{line}{index < lines.length - 1 ? "\n" : ""}</span>
  ))}</pre>;
}
