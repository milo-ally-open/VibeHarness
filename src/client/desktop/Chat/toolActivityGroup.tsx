import { useState, type ReactNode } from "react";
import { LuChevronRight, LuListChecks } from "react-icons/lu";
import type { ToolLifecycleEvent } from "./toolEvents.js";
import { translate } from "../I18n/i18n.js";
import "./toolActivityGroup.css";

export function ToolActivityGroup({
  events,
  running,
  defaultOpen = false,
  planCallId,
  renderEvent,
}: {
  readonly events: readonly ToolLifecycleEvent[];
  readonly running: boolean;
  readonly defaultOpen?: boolean;
  readonly planCallId?: string;
  readonly renderEvent: (event: ToolLifecycleEvent) => ReactNode;
}) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const tools = events.filter((event) =>
    event.type === "tool_start" || event.type === "tool_result");
  const failed = tools.filter((event) => event.isError === true).length;
  const thoughts = events.filter((event) =>
    event.type === "assistant_reasoning_stream").length;
  // Keep the last turn's cards visible after the Agent finishes. The previous
  // running-only default made the whole group collapse on the terminal render,
  // which looked like tool calls had disappeared from chat.
  const open = userOpen ?? (running || defaultOpen);

  const summary = tools.length > 0
    ? `${translate("chat.executionTools", { count: tools.length })}${failed > 0 ? ` · ${translate("chat.failCount", { count: failed })}` : ""}`
    : translate("chat.thoughtCount", { count: thoughts });
  const label = thoughts > 0 && tools.length > 0
    ? `${summary} · ${translate("chat.thoughtCount", { count: thoughts })}`
    : summary;
  const planEvent = planCallId
    ? events.find((event) => event.type === "plan_updated"
      && event.callId === planCallId)
      ?? events.find((event) => event.type === "tool_result"
        && event.tool === "update_plan"
        && event.callId === planCallId
        && event.isError !== true)
    : undefined;
  const planData = planEvent && typeof planEvent === "object" ? planEvent : {};
  const planInput = planData.input && typeof planData.input === "object"
    && !Array.isArray(planData.input)
    ? planData.input as Record<string, unknown>
    : planData;
  const planSteps = Array.isArray(planInput.steps)
    ? planInput.steps.flatMap((value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return [];
        const step = value as Record<string, unknown>;
        if (typeof step.title !== "string" || typeof step.status !== "string") return [];
        return [{ title: step.title, status: step.status }];
      })
    : [];
  const planCompleted = planSteps.filter((step) => step.status === "completed").length;
  const activePlanStep = planSteps.find((step) => step.status === "in_progress");

  return (
    <section className="mc-toolactivity">
      <button
        className="mc-toolactivity__head"
        type="button"
        aria-expanded={open}
        onClick={() => setUserOpen(!open)}
      >
        <span className="mc-toolactivity__chevron" aria-hidden="true">
          <LuChevronRight size={12} data-open={open} />
        </span>
        <span>{label}</span>
      </button>
      {open ? <div className="mc-toolactivity__items">
        {events.map((event, index) => (
          <div key={`${String(event.callId ?? event.type)}:${index}`}>
            {renderEvent(event)}
          </div>
        ))}
        {planSteps.length > 0 ? <div className="mc-toolactivity__plan" role="status">
          <LuListChecks size={14} aria-hidden="true" />
          <span>{translate(activePlanStep ? "chat.planCurrent" : "chat.planProgress")}</span>
          <strong>{translate("chat.itemsCompleted", { done: planCompleted, total: planSteps.length })}</strong>
          {activePlanStep ? <span className="mc-toolactivity__plan-step">{activePlanStep.title}</span> : null}
        </div> : null}
      </div> : null}
    </section>
  );
}
