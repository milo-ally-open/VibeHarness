import { LuCircleCheck, LuCircleX, LuLoaderCircle } from "react-icons/lu";
import { AssistantMessage } from "./assistantMessage.js";
import { ReasoningEventCard, ToolEventCard } from "./toolEventCard.js";
import { translate } from "../I18n/i18n.js";

export type AgentEvent = Record<string, unknown> & {
  type?: string;
};

export function EventCard({ event, compact = false }: {
  readonly event: AgentEvent;
  readonly compact?: boolean;
}) {
  const type = String(event.type ?? "event");
  if (type === "permission_blocked") {
    return <div className="event-note event-note--permission">
      {translate("mainRuntime.permissionBlockedCard", { tool: String(event.tool ?? translate("mainRuntime.thisAction")) })}
    </div>;
  }
  if (type === "assistant_reasoning_stream" || type === "reasoning_delta") {
    return <ReasoningEventCard text={String(event.text ?? "")} streaming={event.streaming === true} />;
  }
  if (type === "text_delta" || type === "assistant_stream") {
    const createdAt = typeof event.receivedAt === "number" || typeof event.receivedAt === "string"
      ? event.receivedAt
      : typeof event.ts === "number" || typeof event.ts === "string"
        ? event.ts
        : undefined;
    return <AssistantMessage content={String(event.text ?? "")} streaming={event.streaming === true} createdAt={createdAt} />;
  }
  if (type === "tool_result" || type === "tool_start") {
    return <ToolEventCard event={event} compact={compact} />;
  }
  if (type === "file_changed" || type === "plan_updated") return null;
  if (type === "compaction") {
    const status = event.status === "failed"
      ? "failed"
      : event.status === "completed" || event.status === "interrupted"
        ? "completed"
        : "running";
    const label = status === "running"
      ? translate("chat.compacting")
      : status === "failed"
        ? translate("chat.compactionFailed")
        : translate("chat.compacted");
    return <span className="mc-compaction__content" role="status" aria-live="polite">
      {status === "running"
        ? <LuLoaderCircle className="mc-compaction__spin" size={14} aria-hidden="true" />
        : status === "failed"
          ? <LuCircleX className="mc-compaction__icon" size={14} aria-hidden="true" />
          : <LuCircleCheck className="mc-compaction__icon" size={14} aria-hidden="true" />}
      <span className="mc-compaction__text">{label}</span>
    </span>;
  }
  if (type === "turn_interrupted") {
    return <div className="event-note">{event.turnStatus === "aborted"
      ? translate("main.turnStopped")
      : String(event.text ?? translate("main.turnStopped"))}</div>;
  }
  if (type === "error") {
    const error = event.error as { message?: string; name?: string } | undefined;
    if (error?.name === "AbortError") return <div className="event-note">{translate("main.turnStopped")}</div>;
    return <div className="error-event">{String(error?.message ?? translate("main.runError"))}</div>;
  }
  if (type === "model_fallback") {
    return <div className="event-note">{translate("main.modelUnavailable", { model: String(event.toModel ?? "") })}</div>;
  }
  if (type === "provider_retry") {
    const phase = String(event.phase ?? "");
    if (phase === "started") {
      const reason = typeof event.reason === "string" ? `: ${event.reason}` : "";
      return <div className="event-note">
        {translate("mainRuntime.retryingIn", {
          seconds: Math.ceil(Number(event.delayMs ?? 0) / 1_000),
          attempt: String(event.attempt ?? "?"),
          max: String(event.maxAttempts ?? "?"),
          reason,
        })}
      </div>;
    }
    if (phase === "recovered") return <div className="event-note">{translate("main.modelRecovered")}</div>;
    if (phase === "stopped") return <div className="event-note">{translate("main.modelRetryStopped")}</div>;
  }
  return <div className="event-note">{type === "done" ? translate("main.turnComplete") : type === "budget_exhausted" ? translate("main.runError") : type}</div>;
}
