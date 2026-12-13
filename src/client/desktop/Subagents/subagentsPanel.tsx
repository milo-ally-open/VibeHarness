import { useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import {
  LuArrowUp,
  LuArrowUpRight,
  LuChevronRight,
  LuCircleCheck,
  LuCircleX,
  LuLoaderCircle,
  LuSquare,
  LuWorkflow,
} from "react-icons/lu";
import { Markdown } from "../Chat/module.js";
import "./subagentsPanel.css";

export interface SubagentActivity {
  readonly parentSessionId: string;
  readonly childSessionId: string;
  readonly runId: string;
  readonly role: string;
  readonly task: string;
  readonly background?: boolean;
  readonly status: "running" | "completed" | "failed" | "aborted" | "interrupted";
  readonly startedAt: string;
  readonly output: string;
  readonly toolCalls: number;
  readonly preparing?: string;
  readonly durationMs?: number;
  readonly error?: string;
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
  readonly childResult?: {
    readonly valid: boolean;
    readonly summary: string;
    readonly invalidReason?: string;
    readonly findings?: readonly { readonly severity: string }[];
  };
}

function statusLabel(status: SubagentActivity["status"]): string {
  if (status === "running") return "运行中";
  if (status === "completed") return "已完成";
  if (status === "aborted") return "已停止";
  if (status === "interrupted") return "应用关闭时中断";
  return "失败";
}

function formatTokens(value: number | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value < 1_000) return String(value);
  if (value < 10_000) return `${(value / 1_000).toFixed(1)}k`;
  return `${Math.round(value / 1_000)}k`;
}

export function SubagentsPanel({
  runs,
  onOpen,
  onStop,
  onSteer,
  onContinue,
}: {
  readonly runs: readonly SubagentActivity[];
  readonly onOpen: (childSessionId: string) => void;
  readonly onStop: (childSessionId: string) => void;
  readonly onSteer: (childSessionId: string, message: string) => Promise<void>;
  readonly onContinue: (childSessionId: string, message: string) => Promise<void>;
}) {
  const doneId = useId();
  const [doneOpen, setDoneOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const ordered = [...runs].sort((left, right) => {
    if (left.status !== right.status) {
      if (left.status === "running") return -1;
      if (right.status === "running") return 1;
    }
    return right.startedAt.localeCompare(left.startedAt);
  });
  const active = ordered.filter((run) => run.status === "running");
  const finished = ordered.filter((run) => run.status !== "running");
  const foldSignature = ordered.map((run) => `${run.childSessionId}:${run.status}`).join("|");

  useEffect(() => {
    if (active.length === 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active.length]);

  useEffect(() => {
    setDoneOpen(false);
  }, [foldSignature]);

  const renderRun = (run: SubagentActivity) => {
    const startedAt = Date.parse(run.startedAt);
    const liveDuration = run.status === "running" && Number.isFinite(startedAt)
      ? Math.max(0, now - startedAt)
      : undefined;
    const durationMs = run.durationMs ?? liveDuration;
    const inputTokens = formatTokens(run.usage?.inputTokens);
    const outputTokens = formatTokens(run.usage?.outputTokens);
    const resultLabel = run.childResult === undefined
      ? undefined
      : run.childResult.valid ? "结果已校验" : "结果未通过校验";
    const criticalFindings = run.childResult?.findings
      ?.filter((finding) => finding.severity === "critical").length ?? 0;

    return (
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
          {run.background && <span>后台</span>}
        </header>
        <p className="subagents-panel__task">{run.task}</p>
        {run.preparing && (
          <p className="subagents-panel__preparing" role="status">
            <LuLoaderCircle size={13} />
            <span>{run.preparing}</span>
          </p>
        )}
        <div className="subagents-panel__actions">
          <button
            type="button"
            className="subagents-panel__open"
            onClick={() => onOpen(run.childSessionId)}
          >
            打开子会话
            <LuArrowUpRight size={13} aria-hidden="true" />
          </button>
          {run.status === "running" && (
            <button
              type="button"
              className="subagents-panel__stop"
              title="停止子任务"
              aria-label={`停止 ${run.role}`}
              onClick={() => onStop(run.childSessionId)}
            >
              <LuSquare size={12} />
            </button>
          )}
        </div>
        <SubagentSteerComposer
          childSessionId={run.childSessionId}
          mode={run.status === "running" ? "steer" : "continue"}
          onSteer={onSteer}
          onContinue={onContinue}
        />
        <div className="subagents-panel__meta">
          <span>{run.toolCalls} 次工具调用</span>
          {durationMs !== undefined && <span>{(durationMs / 1_000).toFixed(1)} 秒</span>}
          {(inputTokens !== undefined || outputTokens !== undefined) && (
            <span>
              {inputTokens === undefined ? "" : `输入 ${inputTokens}`}
              {inputTokens !== undefined && outputTokens !== undefined ? " · " : ""}
              {outputTokens === undefined ? "" : `输出 ${outputTokens}`}
            </span>
          )}
          {resultLabel !== undefined && (
            <span
              className="subagents-panel__result"
              data-valid={run.childResult?.valid}
              title={run.childResult?.valid
                ? run.childResult.summary
                : run.childResult?.invalidReason ?? "结果未通过验证"}
            >
              {resultLabel}
              {criticalFindings > 0
                ? ` · ${criticalFindings} 项严重发现`
                : ""}
            </span>
          )}
        </div>
        {run.error && <p className="subagents-panel__error">{run.error}</p>}
        {run.output && (
          <details className="subagents-panel__output" open={run.status === "running"}>
            <summary>{run.status === "running" ? "实时进度" : "任务报告"}</summary>
            <Markdown content={run.output} />
          </details>
        )}
      </article>
    );
  };

  return (
    <div className="subagents-panel">
      <p className="subagents-panel__hint">仅显示当前会话派生的子 Agent。</p>
      {ordered.length === 0 ? (
        <div className="subagents-panel__empty">
          <LuWorkflow size={19} />
          <span>暂无委派任务</span>
          <span>主 Agent 使用 task 工具后，子任务进度会显示在这里。</span>
        </div>
      ) : (
        <>
          {active.map(renderRun)}
          {finished.length > 0 && (
            <section className="subagents-panel__finished">
              <button
                type="button"
                className="subagents-panel__finished-button"
                aria-expanded={doneOpen}
                aria-controls={doneId}
                onClick={() => setDoneOpen((open) => !open)}
              >
                <LuChevronRight
                  className="subagents-panel__finished-chevron"
                  data-open={doneOpen}
                  size={13}
                />
                已结束（{finished.length}）
              </button>
              <div
                className="subagents-panel__finished-body"
                id={doneId}
                data-open={doneOpen}
              >
                {finished.map(renderRun)}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function SubagentSteerComposer({
  childSessionId,
  mode,
  onSteer,
  onContinue,
}: {
  readonly childSessionId: string;
  readonly mode: "steer" | "continue";
  readonly onSteer: (childSessionId: string, message: string) => Promise<void>;
  readonly onContinue: (childSessionId: string, message: string) => Promise<void>;
}) {
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (!text || sending) return;
    setSending(true);
    setError(undefined);
    try {
      if (mode === "steer") await onSteer(childSessionId, text);
      else await onContinue(childSessionId, text);
      setMessage("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <form
        className="subagents-panel__steer"
        data-mode={mode}
        onSubmit={(event) => void submit(event)}
      >
        <textarea
          aria-label="向子 Agent 发送指令"
          value={message}
          rows={1}
          maxLength={4_000}
          placeholder={mode === "steer"
            ? "向运行中的子 Agent 追加指令…"
            : "继续此子 Agent 的任务…"}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          disabled={sending}
        />
        <button
          type="submit"
          aria-label={mode === "steer" ? "发送子 Agent 指令" : "继续子 Agent"}
          title={mode === "steer" ? "发送指令" : "继续任务"}
          disabled={!message.trim() || sending}
        >
          <LuArrowUp size={14} />
        </button>
      </form>
      {error && <p className="subagents-panel__error" role="alert">{error}</p>}
    </>
  );
}
