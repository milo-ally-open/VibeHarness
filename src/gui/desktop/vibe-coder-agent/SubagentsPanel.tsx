import {
  LuCircleCheck,
  LuCircleX,
  LuLoaderCircle,
  LuWorkflow,
} from "react-icons/lu";
import { Markdown } from "./Markdown";
import "./SubagentsPanel.css";

export interface SubagentActivity {
  readonly parentSessionId: string;
  readonly childSessionId: string;
  readonly runId: string;
  readonly role: string;
  readonly task: string;
  readonly status: "running" | "completed" | "failed";
  readonly startedAt: string;
  readonly output: string;
  readonly toolCalls: number;
  readonly durationMs?: number;
  readonly error?: string;
}

function statusLabel(status: SubagentActivity["status"]): string {
  if (status === "running") return "运行中";
  if (status === "completed") return "已完成";
  return "失败";
}

export function SubagentsPanel({ runs }: { readonly runs: readonly SubagentActivity[] }) {
  const ordered = [...runs].sort((left, right) => {
    if (left.status !== right.status) {
      if (left.status === "running") return -1;
      if (right.status === "running") return 1;
    }
    return right.startedAt.localeCompare(left.startedAt);
  });

  return (
    <div className="subagents-panel">
      <p className="subagents-panel__hint">仅显示当前会话派生的子 Agent。</p>
      {ordered.length === 0 ? (
        <div className="subagents-panel__empty">
          <LuWorkflow size={19} />
          <span>暂无委派任务</span>
          <span>主 Agent 使用 task 工具后，子任务进度会显示在这里。</span>
        </div>
      ) : ordered.map((run) => (
        <article
          className="subagents-panel__card"
          data-status={run.status}
          key={run.childSessionId}
        >
          <header className="subagents-panel__header">
            {run.status === "running"
              ? <LuLoaderCircle className="subagents-panel__spinner" size={15} />
              : run.status === "completed"
                ? <LuCircleCheck size={15} />
                : <LuCircleX size={15} />}
            <strong>{run.role}</strong>
            <span>{statusLabel(run.status)}</span>
          </header>
          <p className="subagents-panel__task">{run.task}</p>
          <div className="subagents-panel__meta">
            <span>{run.toolCalls} 次工具调用</span>
            {run.durationMs !== undefined && <span>{(run.durationMs / 1000).toFixed(1)} 秒</span>}
          </div>
          {run.error && <p className="subagents-panel__error">{run.error}</p>}
          {run.output && (
            <details className="subagents-panel__output" open={run.status === "running"}>
              <summary>{run.status === "running" ? "实时进度" : "任务报告"}</summary>
              <Markdown content={run.output} />
            </details>
          )}
        </article>
      ))}
    </div>
  );
}
