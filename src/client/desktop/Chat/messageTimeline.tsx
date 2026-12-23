import { useMemo, type ReactNode } from "react";
import { Markdown } from "./markdown.js";
import { ToolActivityGroup } from "./toolActivityGroup.js";
import { groupChatTurns, latestActivityTurnIndex } from "./messageTurns.js";
import { UserMessage } from "./userMessage.js";
import {
  groupToolActivityEvents,
  type ToolLifecycleEvent,
} from "./toolEvents.js";
import type { TrajectoryMessage } from "./trajectoryRows.js";
import { translate } from "../I18n/i18n.js";

export function ChatTimeline({
  messages,
  events,
  running,
  renderEvent,
  onEditUserMessage,
}: {
  readonly messages: readonly TrajectoryMessage[];
  readonly events: readonly ToolLifecycleEvent[];
  readonly running: boolean;
  readonly renderEvent: (event: ToolLifecycleEvent) => ReactNode;
  readonly onEditUserMessage?: (messageIndex: number, content: string, images: readonly { readonly mimeType: string; readonly data: string }[]) => void | Promise<void>;
}) {
  const turns = useMemo(() => groupChatTurns(messages, events), [messages, events]);
  const latestActivityIndex = latestActivityTurnIndex(turns);
  const latestPlanCallId = [...events].reverse().find((event) =>
    event.type === "tool_result"
      && event.tool === "update_plan"
      && event.isError !== true
      && typeof event.callId === "string",
  )?.callId;

  return <div className="mc-stream__list">
    {turns.map((turn, turnIndex) => {
      const nodes: ReactNode[] = [];
      const deferredAssistantContent: ReactNode[] = [];
      let activity: ToolLifecycleEvent[] = [];
      const turnHasActivity = turn.items.some((item) => item.kind === "event"
        ? item.event.type === "assistant_reasoning_stream"
          || item.event.type === "tool_start"
          || item.event.type === "tool_result"
          || item.event.type === "steer_message"
        : Boolean(item.message.reasoning) || Boolean(item.message.toolCalls?.length));
      // Persisted assistant messages carry the complete reasoning transcript.
      // The streamed reasoning events are already rendered in the activity
      // group, so do not append that same transcript as a second card after
      // the final answer.
      let hasReasoningActivity = false;
      const flushActivity = () => {
        if (!activity.length) return;
        nodes.push(...groupToolActivityEvents(activity).map((item) =>
          item.kind === "activity"
            ? <ToolActivityGroup
              key={item.key}
              events={item.events}
              running={running && turnIndex === turns.length - 1}
              defaultOpen={turnIndex === latestActivityIndex}
              planCallId={typeof latestPlanCallId === "string" ? latestPlanCallId : undefined}
              renderEvent={(event) => event.type === "steer_message"
                ? <div className="mc-steer-message">
                  <UserMessage
                    content={typeof event.text === "string" ? event.text : ""}
                    messageIndex={-1}
                  />
                  <span className="mc-steer-message__status">
                    {translate(event.status === "delivered" ? "chat.steerDelivered" : "chat.steerQueued")}
                  </span>
                </div>
                : renderEvent(event)}
            />
            : <div className="mc-timeline-event" key={item.key}>
              {renderEvent(item.event)}
            </div>,
        ));
        activity = [];
      };
      const flushDeferredAssistantContent = () => {
        nodes.push(...deferredAssistantContent.splice(0));
      };

      for (const item of turn.items) {
        if (item.kind === "event") {
          if (item.event.type === "steer_message") {
            // A steer is part of this still-running Agent turn. Keep it inside
            // the activity group so thoughts after the steer do not become a
            // detached second "thinking" section.
            activity.push(item.event);
            continue;
          }
          if (item.event.type === "assistant_reasoning_stream") {
            hasReasoningActivity = true;
          }
          if (item.event.type === "assistant_stream"
            && turnHasActivity) {
            // Text emitted in the same model iteration as a tool call is a
            // preamble. Keep it after the associated activity so the visible
            // order remains thinking, tools, then assistant response.
            deferredAssistantContent.push(<div className="mc-timeline-event" key={`event:${item.index}`}>
              {renderEvent(item.event)}
            </div>);
            continue;
          }
          activity.push(item.event);
          continue;
        }

        const { message, index } = item;
        // Tool-result transcript messages are represented by the adjacent
        // tool activity event. Skipping them must not split that activity
        // group or release assistant text that is waiting behind the tool.
        if (message.role === "tool") continue;

        if (message.role === "assistant") {
          if (message.toolCalls?.length) {
            if (message.reasoning) {
              hasReasoningActivity = true;
              activity.push({
                type: "assistant_reasoning_stream",
                text: message.reasoning,
                streaming: false,
                ...(message.createdAt ? { receivedAt: message.createdAt } : {}),
              });
            }
            if (message.content) deferredAssistantContent.push(<div
              className="message-turn-item"
              data-message-index={index}
              key={`message:${index}`}
            >
              <article className="message message--assistant">
                <div className="message-content"><Markdown content={message.content} /></div>
              </article>
            </div>);
            continue;
          }
          // Older or recovered sessions may only have persisted reasoning and
          // no live reasoning event. Put it into the same expandable activity
          // group, immediately before the reply, instead of rendering a
          // detached thought card after the tools.
          if (message.reasoning && !hasReasoningActivity) {
            hasReasoningActivity = true;
            activity.push({
              type: "assistant_reasoning_stream",
              text: message.reasoning,
              streaming: false,
              ...(message.createdAt ? { receivedAt: message.createdAt } : {}),
            });
          }
          if (turnHasActivity) {
            // Persisted message timestamps can predate the live tool events
            // emitted by the same run. Keep the final response after the full
            // execution group instead of splitting the turn around it.
            deferredAssistantContent.push(<div
              className="message-turn-item"
              data-message-index={index}
              key={`message:${index}`}
            >
              <article className="message message--assistant">
                <div className="message-content"><Markdown content={message.content} /></div>
              </article>
            </div>);
            continue;
          }
          flushActivity();
          flushDeferredAssistantContent();
          nodes.push(<div
            className="message-turn-item"
            data-message-index={index}
            key={`message:${index}`}
          >
            <article className="message message--assistant">
              <div className="message-content">
                <Markdown content={message.content} />
              </div>
            </article>
          </div>);
          continue;
        }

        flushActivity();
        flushDeferredAssistantContent();
        if (message.role === "user") {
          nodes.push(<UserMessage
            content={message.content}
            images={message.images}
            messageIndex={index}
            onEdit={onEditUserMessage}
            key={`message:${index}`}
          />);
          continue;
        }

        nodes.push(<div
          className="message-turn-item"
          data-message-index={index}
          key={`message:${index}`}
        >
          <article className={`message message--${message.role}`}>
            {message.role !== "user" && <div className="message-author">
              {translate("chat.toolLabel", { name: message.name ?? "result" })}
            </div>}
            <div className="message-content">
              {message.content}
            </div>
          </article>
        </div>);
      }

      flushActivity();
      flushDeferredAssistantContent();
      return <div className="mc-turn" key={turn.key}>
        <div className="mc-turn__body">{nodes}</div>
      </div>;
    })}
  </div>;
}
