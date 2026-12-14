import { useEffect, useState, type ReactNode } from "react";
import { LuChevronRight } from "react-icons/lu";
import type { ToolLifecycleEvent } from "./toolEvents.js";
import "./toolActivityGroup.css";

export function ToolActivityGroup({
  events,
  running,
  renderEvent,
}: {
  readonly events: readonly ToolLifecycleEvent[];
  readonly running: boolean;
  readonly renderEvent: (event: ToolLifecycleEvent) => ReactNode;
}) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const tools = events.filter((event) =>
    event.type === "tool_start" || event.type === "tool_result");
  const failed = tools.filter((event) => event.isError === true).length;
  const thoughts = events.filter((event) =>
    event.type === "assistant_reasoning_stream").length;
  const open = userOpen ?? running;

  useEffect(() => {
    if (!running) setUserOpen(null);
  }, [running]);

  const summary = tools.length > 0
    ? `执行工具 ${tools.length} 次${failed > 0 ? ` · 失败 ${failed} 次` : ""}`
    : `思考 ${thoughts} 次`;
  const label = thoughts > 0 && tools.length > 0
    ? `${summary} · 思考 ${thoughts} 次`
    : summary;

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
      </div> : null}
    </section>
  );
}
