import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  LuChevronRight,
  LuCircle,
  LuCircleCheck,
  LuCircleX,
  LuLoaderCircle,
  LuPause,
  LuSparkles,
} from "react-icons/lu";
import type { ToolLifecycleEvent } from "./toolEvents.js";
import { formatReasoningPreview } from "./toolProgress.js";
import { translate } from "../I18n/i18n.js";
import "./toolActivityGroup.css";
import "./liveText.css";
import { LiveText } from "./liveText.js";
import { toolDisplayName } from "./toolDisplayName.js";
import { displayBrowserAddress } from "../Browser/browserAddress.js";

type PlanStep = {
  readonly title: string;
  readonly status: "pending" | "in_progress" | "completed" | "cancelled";
};

function isPlanEvent(event: ToolLifecycleEvent): boolean {
  if (event.type === "plan_updated") return true;
  return (event.type === "tool_start" || event.type === "tool_result")
    && event.tool === "update_plan"
    && event.isError !== true;
}

function readPlanSteps(event: ToolLifecycleEvent | undefined): PlanStep[] {
  if (!event || typeof event !== "object") return [];
  const planInput = event.input && typeof event.input === "object" && !Array.isArray(event.input)
    ? event.input as Record<string, unknown>
    : event;
  if (!Array.isArray(planInput.steps)) return [];
  return planInput.steps.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const step = value as Record<string, unknown>;
    if (typeof step.title !== "string" || typeof step.status !== "string") return [];
    if (!["pending", "in_progress", "completed", "cancelled"].includes(step.status)) return [];
    const title = step.title.trim();
    return title ? [{ title, status: step.status as PlanStep["status"] }] : [];
  });
}

function extractPlanSteps(
  events: readonly ToolLifecycleEvent[],
  planCallId?: string,
): PlanStep[] {
  if (planCallId) {
    const targeted = events.find((event) => event.type === "plan_updated" && event.callId === planCallId)
      ?? [...events].reverse().find((event) =>
        (event.type === "tool_result" || event.type === "tool_start")
        && event.tool === "update_plan"
        && event.callId === planCallId
        && event.isError !== true);
    const steps = readPlanSteps(targeted);
    if (steps.length > 0) return steps;
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event || !isPlanEvent(event)) continue;
    const steps = readPlanSteps(event);
    if (steps.length > 0) return steps;
  }
  return [];
}

function actionSummary(event: ToolLifecycleEvent | undefined) {
  if (!event) return undefined;
  if (event.type === "assistant_reasoning_stream") {
    const detail = formatReasoningPreview(event.text);
    return {
      label: translate(event.streaming === true ? "toolCard.thinking" : "toolCard.reasoning"),
      detail,
      status: event.streaming === true ? "" : translate("toolCard.completed"),
      statusKind: event.streaming === true ? "running" : "ok",
    };
  }
  if (event.type !== "tool_start" && event.type !== "tool_result") return undefined;
  const tool = typeof event.tool === "string" ? event.tool : "";
  const label = tool ? toolDisplayName(tool) : translate("toolCard.tool");
  const input = event.input && typeof event.input === "object" && !Array.isArray(event.input)
    ? event.input as Record<string, unknown>
    : {};
  const rawDetail = [input.command, input.path, input.pattern, input.query, input.url, input.description, input.task, input.name]
    .find((value): value is string => typeof value === "string" && value.trim().length > 0)
    ?.trim();
  const detail = rawDetail && /^https?:\/\//i.test(rawDetail) ? displayBrowserAddress(rawDetail) : rawDetail;
  const running = event.type === "tool_start";
  const failed = !running && event.isError === true;
  return {
    label,
    detail,
    status: running ? "" : translate(failed ? "toolCard.failure" : "toolCard.completed"),
    statusKind: running ? "running" : failed ? "failed" : "ok",
  };
}

export function automaticActivityOpenState(
  _currentEventIndex: number,
  userToggled: boolean,
  steerMessageCount = 0,
): boolean | undefined {
  if (steerMessageCount > 0) return true;
  return userToggled ? undefined : false;
}

export function ToolActivityGroup({
  events,
  planCallId,
  running = false,
  defaultOpen = false,
  renderEvent,
}: {
  readonly events: readonly ToolLifecycleEvent[];
  readonly planCallId?: string;
  readonly running?: boolean;
  readonly defaultOpen?: boolean;
  readonly renderEvent: (event: ToolLifecycleEvent) => ReactNode;
}) {
  const planSteps = extractPlanSteps(events, planCallId);
  const visibleEvents = planSteps.length > 0
    ? events.filter((event) => !isPlanEvent(event))
    : events;
  const completedToolIds = new Set(visibleEvents
    .filter((event) => event.type === "tool_result" && typeof event.callId === "string")
    .map((event) => String(event.callId)));
  let currentEventIndex = -1;
  for (let index = visibleEvents.length - 1; index >= 0; index -= 1) {
    const event = visibleEvents[index];
    const runningTool = event?.type === "tool_start"
      && (typeof event.callId !== "string" || !completedToolIds.has(event.callId));
    if (event?.streaming === true || runningTool) {
      currentEventIndex = index;
      break;
    }
  }
  // Keep activity folded by default, but reveal steering activity immediately and keep it expanded so a delivered message does not look like a frozen run.
  const steerMessageCount = visibleEvents.filter((event) =>
    event.type === "steer_message").length;
  const [open, setOpen] = useState(defaultOpen || steerMessageCount > 0);
  const [taskOpen, setTaskOpen] = useState(true);
  const userToggledRef = useRef(defaultOpen);
  useEffect(() => {
    const nextOpen = automaticActivityOpenState(
      currentEventIndex,
      userToggledRef.current,
      steerMessageCount,
    );
    if (nextOpen !== undefined) setOpen(nextOpen);
  }, [currentEventIndex, steerMessageCount]);
  const detailId = useId();
  const taskListId = useId();
  const planCompleted = planSteps.filter((step) => step.status === "completed").length;
  const activePlanStep = planSteps.find((step) => step.status === "in_progress");
  let summaryEventIndex = currentEventIndex;
  if (summaryEventIndex < 0) {
    for (let index = visibleEvents.length - 1; index >= 0; index -= 1) {
      const type = visibleEvents[index]?.type;
      if (type === "assistant_reasoning_stream" || type === "tool_start" || type === "tool_result") {
        summaryEventIndex = index;
        break;
      }
    }
  }
  const activeSummary = actionSummary(visibleEvents[summaryEventIndex]);
  const thoughts = visibleEvents.filter((event) => event.type === "assistant_reasoning_stream").length;
  const toolCalls = visibleEvents.filter((event) => event.type === "tool_start" || event.type === "tool_result");
  const toolCount = new Set(toolCalls.map((event, index) =>
    typeof event.callId === "string" ? event.callId : `tool:${index}`)).size;
  const failureCount = visibleEvents.filter((event) => event.type === "tool_result" && event.isError === true).length;
  // A tool result can arrive before the next model request starts. Keep the
  // current action visible throughout that gap while the run is still active.
  const liveSummary = running;
  const summary = liveSummary && activeSummary
    ? { ...activeSummary, status: "", statusKind: "running" }
    : {
        label: translate("chat.turnSummary"),
        detail: translate("chat.summaryCounts", { thoughts, tools: toolCount }),
        status: failureCount > 0
          ? translate("chat.failedCount", { count: failureCount })
          : planSteps.length > 0
            ? translate("chat.stepFraction", { done: planCompleted, total: planSteps.length })
            : translate("toolCard.completed"),
        statusKind: failureCount > 0 ? "failed" : "ok",
      };
  return <section className="mc-toolactivity" aria-label={translate("chat.timeline")}>
    {planSteps.length > 0 ? <div className="mc-taskcard-wrap">
      <button
        className="mc-taskcard__head"
        type="button"
        aria-expanded={taskOpen}
        aria-controls={taskListId}
        onClick={() => setTaskOpen((value) => !value)}
      >
        <span className="mc-taskcard__ring" aria-hidden="true" />
        <span className="mc-taskcard__progress">{translate("chat.stepFraction", { done: planCompleted, total: planSteps.length })}</span>
        {!taskOpen && activePlanStep ? <span className="mc-taskcard__active">{activePlanStep.title}</span> : null}
        <LuChevronRight className="mc-toolactivity__chevron" size={14} data-open={taskOpen} aria-hidden="true" />
      </button>
      {taskOpen ? <div className="mc-taskcard" id={taskListId} role="status" aria-label={translate("chat.planProgress")}>
        {planSteps.map((step, index) => <div
          className="mc-taskcard__step"
          data-status={step.status}
          data-paused={step.status === "in_progress" && !running ? "true" : undefined}
          key={`${index}:${step.title}`}
        >
          {step.status === "completed"
            ? <LuCircleCheck size={15} aria-hidden="true" />
            : step.status === "in_progress"
              ? running
                ? <LuLoaderCircle size={15} className="mc-toolrow__spin" aria-hidden="true" />
                : <LuPause size={15} aria-hidden="true" />
              : step.status === "cancelled"
                ? <LuCircleX size={15} aria-hidden="true" />
                : <LuCircle size={15} aria-hidden="true" />}
          <span className="mc-taskcard__title">{step.title}</span>
        </div>)}
      </div> : null}
    </div> : null}
    {visibleEvents.length > 0 ? <>
      <button
        className="mc-toolactivity__head"
        type="button"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => {
          userToggledRef.current = true;
          setOpen((value) => !value);
        }}
      >
        {summary ? <span className="mc-toolactivity__summary" data-running={summary.statusKind === "running" || undefined} title={[summary.label, summary.detail, summary.status].filter(Boolean).join(" · ")}>
          <span className="mc-toolactivity__summary-label">{summary.statusKind === "running" ? <LiveText text={summary.label} /> : summary.label}</span>
          {summary.detail ? <span className="mc-toolactivity__summary-detail">{summary.statusKind === "running" ? <LiveText text={summary.detail} /> : summary.detail}</span> : null}
          {summary.status ? <span className="mc-toolactivity__summary-status" data-status={summary.statusKind}>{summary.status}</span> : null}
        </span> : <><LuSparkles className="mc-toolactivity__summary-icon" size={14} aria-hidden="true" /><span>{translate("chat.timeline")}</span></>}
        <LuChevronRight className="mc-toolactivity__chevron" size={14} data-open={open} aria-hidden="true" />
      </button>
      <div className="mc-toolactivity__collapse" id={detailId} data-open={open}>
        {open ? <div className="mc-toolactivity__items">
          {visibleEvents.map((event, index) => <div
            className="mc-toolactivity__row"
            data-current={index === currentEventIndex || undefined}
            aria-current={index === currentEventIndex ? "step" : undefined}
            key={`${String(event.callId ?? event.type)}:${index}`}
          >
            {renderEvent(event)}
          </div>)}
        </div> : null}
      </div>
    </> : null}
  </section>;
}
