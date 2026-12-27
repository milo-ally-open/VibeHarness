import { memo, useEffect, useId, useState } from "react";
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
import { translate } from "../I18n/i18n.js";
import "./subagentsPanel.css";

export interface SubagentActivity {
  readonly parentSessionId: string;
  readonly childSessionId: string;
  readonly runId: string;
  readonly role: string;
  readonly roleId?: string;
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
  if (status === "running") return translate("subagent.running");
  if (status === "completed") return translate("subagent.completed");
  if (status === "aborted") return translate("subagent.stopped");
  if (status === "interrupted") return translate("subagent.interrupted");
  return translate("subagent.failed");
}

function formatTokens(value: number | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value < 1_000) return String(value);
  if (value < 10_000) return `${(value / 1_000).toFixed(1)}k`;
  return `${Math.round(value / 1_000)}k`;
}

export const SubagentsPanel = memo(function SubagentsPanel({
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
      : run.childResult.valid ? translate("subagent.valid") : translate("subagent.invalid");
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
          {run.background && <span>{translate("subagent.background")}</span>}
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
            {translate("subagent.open")}
            <LuArrowUpRight size={13} aria-hidden="true" />
          </button>
          {run.status === "running" && (
            <button
              type="button"
              className="subagents-panel__stop"
              title={translate("subagent.stop")}
              aria-label={`${translate("subagent.stop")} ${run.role}`}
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
          <span>{translate("subagent.toolCalls", { count: run.toolCalls })}</span>
          {durationMs !== undefined && <span>{translate("subagent.seconds", { count: (durationMs / 1_000).toFixed(1) })}</span>}
          {(inputTokens !== undefined || outputTokens !== undefined) && (
            <span>
              {inputTokens === undefined ? "" : translate("subagent.input", { count: inputTokens })}
              {inputTokens !== undefined && outputTokens !== undefined ? " · " : ""}
              {outputTokens === undefined ? "" : translate("subagent.output", { count: outputTokens })}
            </span>
          )}
          {resultLabel !== undefined && (
            <span
              className="subagents-panel__result"
              data-valid={run.childResult?.valid}
              title={run.childResult?.valid
                ? run.childResult.summary
                : run.childResult?.invalidReason ?? translate("subagent.invalidTitle")}
            >
              {resultLabel}
              {criticalFindings > 0
                ? ` · ${translate("subagent.critical", { count: criticalFindings })}`
                : ""}
            </span>
          )}
        </div>
        {run.error && <p className="subagents-panel__error">{run.error}</p>}
        {run.output && (
          <details className="subagents-panel__output" open={run.status === "running"}>
            <summary>{translate(run.status === "running" ? "subagent.live" : "subagent.report")}</summary>
            <Markdown content={run.output} streaming={run.status === "running"} />
          </details>
        )}
      </article>
    );
  };

  return (
    <div className="subagents-panel">
      <p className="subagents-panel__hint">{translate("subagent.hint")}</p>
      {ordered.length === 0 ? (
        <div className="subagents-panel__empty">
          <LuWorkflow size={19} />
          <span>{translate("subagent.empty")}</span>
          <span>{translate("subagent.emptyDescription")}</span>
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
                {translate("subagent.finished", { count: finished.length })}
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
});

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
          aria-label={translate("subagent.messageLabel")}
          value={message}
          rows={1}
          maxLength={4_000}
          placeholder={translate(mode === "steer" ? "subagent.steerPlaceholder" : "subagent.continuePlaceholder")}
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
          aria-label={translate(mode === "steer" ? "subagent.send" : "subagent.continue")}
          title={translate(mode === "steer" ? "subagent.sendTitle" : "subagent.continueTitle")}
          disabled={!message.trim() || sending}
        >
          <LuArrowUp size={14} />
        </button>
      </form>
      {error && <p className="subagents-panel__error" role="alert">{error}</p>}
    </>
  );
}
