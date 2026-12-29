import { memo, useMemo, type ReactNode } from "react";
import { AssistantMessage } from "./assistantMessage.js";
import {
  groupCheckpointsByTurn,
  type CheckpointEntry,
  type CheckpointFileEntry,
} from "./checkpointDiff.js";
import { ToolActivityGroup } from "./toolActivityGroup.js";
import { TurnCheckpointCard } from "./turnCheckpointCard.js";
import { groupChatTurns } from "./messageTurns.js";
import { UserMessage } from "./userMessage.js";
import {
  groupToolActivityEvents,
  type ToolLifecycleEvent,
} from "./toolEvents.js";
import type { TrajectoryMessage, TrajectoryTurn } from "./trajectoryRows.js";
import { translate, useLocale } from "../I18n/i18n.js";

export const ChatTimeline = memo(function ChatTimeline({
  messages,
  events,
  running,
  defaultActivityOpen = false,
  renderEvent,
  onEditUserMessage,
  planReview,
  hiddenPlanMessageIndex,
  hiddenPlanTurnIndex,
  turns: journalTurns = [],
  checkpoints = [],
  confirmingCheckpointId,
  checkpointError,
  onUndoCheckpoint,
  onViewCheckpointChanges,
  onSelectCheckpointFile,
}: {
  readonly messages: readonly TrajectoryMessage[];
  readonly events: readonly ToolLifecycleEvent[];
  readonly running: boolean;
  readonly defaultActivityOpen?: boolean;
  readonly renderEvent: (event: ToolLifecycleEvent) => ReactNode;
  readonly onEditUserMessage?: (messageIndex: number, content: string, images: readonly { readonly mimeType: string; readonly data: string }[]) => void | Promise<void>;
  readonly planReview?: { readonly messageIndex: number; readonly actions: ReactNode };
  readonly hiddenPlanMessageIndex?: number;
  readonly hiddenPlanTurnIndex?: number;
  readonly turns?: readonly TrajectoryTurn[];
  readonly checkpoints?: readonly CheckpointEntry[];
  readonly confirmingCheckpointId?: string | null;
  readonly checkpointError?: { readonly id: string; readonly message: string } | null;
  readonly onUndoCheckpoint?: (checkpoint: CheckpointEntry) => void;
  readonly onViewCheckpointChanges?: (checkpoint: CheckpointEntry) => void;
  readonly onSelectCheckpointFile?: (checkpoint: CheckpointEntry, file: CheckpointFileEntry) => void;
}) {
  useLocale();
  const turns = useMemo(() => groupChatTurns(messages, events), [messages, events]);
  const checkpointsByTurn = useMemo(
    () => groupCheckpointsByTurn(journalTurns, messages, checkpoints, turns.length),
    [journalTurns, messages, checkpoints, turns.length],
  );
  const latestPlanCallId = [...events].reverse().find((event) =>
    event.type === "tool_result"
      && event.tool === "update_plan"
      && event.isError !== true
      && typeof event.callId === "string",
  )?.callId;

  return <div className="mc-stream__list" aria-busy={running}>
    {turns.map((turn, turnIndex) => {
      const turnRunning = running && turnIndex === turns.length - 1;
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
              planCallId={typeof latestPlanCallId === "string" ? latestPlanCallId : undefined}
              running={turnRunning}
              defaultOpen={defaultActivityOpen}
              renderEvent={renderEvent}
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

      for (const [turnItemIndex, item] of turn.items.entries()) {
        if (item.kind === "event") {
          if ((item.event.type === "assistant_stream" || item.event.type === "text_delta")
            && hiddenPlanTurnIndex !== undefined
            && item.event.turnIndex === hiddenPlanTurnIndex) continue;
          if (item.event.type === "steer_message") {
            // A steer is an explicit user message in the transcript, not a detail of the foldable tool summary.
            flushActivity();
            flushDeferredAssistantContent();
            const queueId = typeof item.event.queueId === "string" ? item.event.queueId : `event-${item.index}`;
            nodes.push(<div className="mc-steer-message message-turn-item" key={`steer:${queueId}`}>
              <UserMessage
                content={typeof item.event.text === "string" ? item.event.text : ""}
                createdAt={typeof item.event.receivedAt === "number" || typeof item.event.receivedAt === "string" ? item.event.receivedAt : undefined}
                messageIndex={-1}
              />
              <span className="mc-steer-message__status">
                {translate(item.event.status === "delivered" ? "chat.steerDelivered" : "chat.steerQueued")}
              </span>
            </div>);
            continue;
          }
          if (item.event.type === "compaction") {
            flushActivity();
            flushDeferredAssistantContent();
            const compactionId = typeof item.event.id === "string"
              ? item.event.id
              : typeof item.event.compactionId === "string"
                ? item.event.compactionId
                : `compaction-${item.index}`;
            const compactionStatus = item.event.status === "failed"
              ? "failed"
              : item.event.status === "completed" || item.event.status === "interrupted"
                ? "completed"
                : "running";
            nodes.push(<div
              className="mc-compaction"
              data-status={compactionStatus}
              key={`compaction:${compactionId}`}
            >
              {renderEvent(item.event)}
            </div>);
            continue;
          }
          if (item.event.type === "assistant_reasoning_stream") {
            hasReasoningActivity = true;
          }
          if (item.event.type === "assistant_stream"
            && turnHasActivity) {
            const followedByAnotherToolCall = turn.items.slice(turnItemIndex + 1).some((later) =>
              later.kind === "event"
                ? later.event.type === "tool_start" || later.event.type === "tool_result"
                : later.message.role === "assistant" && Boolean(later.message.toolCalls?.length));
            if (followedByAnotherToolCall) {
              // Intermediate text from a model request that is about to call
              // tools is orchestration output, not another assistant answer.
              continue;
            }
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
          if (index === hiddenPlanMessageIndex && !message.toolCalls?.length) continue;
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
            // Assistant messages carrying tool calls are internal steps in
            // this user turn. Their content is often short/partial and used
            // to appear as a cascade of extra child-Agent chat bubbles.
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
              <AssistantMessage content={message.content} createdAt={message.createdAt} />
              {planReview?.messageIndex === index && planReview.actions}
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
            <AssistantMessage content={message.content} createdAt={message.createdAt} />
            {planReview?.messageIndex === index && planReview.actions}
          </div>);
          continue;
        }

        flushActivity();
        flushDeferredAssistantContent();
        if (message.role === "user") {
          nodes.push(<UserMessage
            content={message.content}
            images={message.images}
            createdAt={message.createdAt}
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
      const turnCheckpoints = !turnRunning ? checkpointsByTurn.get(turnIndex) : undefined;
      if (turnCheckpoints?.length) {
        for (const checkpoint of turnCheckpoints) {
          nodes.push(<TurnCheckpointCard
            key={`checkpoint:${checkpoint.id}`}
            checkpoint={checkpoint}
            confirmingUndo={confirmingCheckpointId === checkpoint.id}
            errorMessage={checkpointError?.id === checkpoint.id ? checkpointError.message : undefined}
            onUndo={onUndoCheckpoint}
            onViewChanges={onViewCheckpointChanges}
            onSelectFile={onSelectCheckpointFile}
          />);
        }
      }
      return <div className="mc-turn" key={turn.key}>
        <div className="mc-turn__body">{nodes}</div>
      </div>;
    })}
  </div>;
});
