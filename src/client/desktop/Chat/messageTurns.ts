import type { TrajectoryMessage } from "./trajectoryRows.js";
import type { ToolLifecycleEvent } from "./toolEvents.js";

export type ChatTimelineItem =
  | {
    readonly kind: "message";
    readonly index: number;
    readonly message: TrajectoryMessage;
  }
  | {
    readonly kind: "event";
    readonly index: number;
    readonly event: ToolLifecycleEvent;
  };

export type ChatTurn = {
  readonly key: string;
  readonly items: readonly ChatTimelineItem[];
};

/** Group persisted messages by user turn and place live events on their timeline. */
export function groupChatTurns(
  messages: readonly TrajectoryMessage[],
  events: readonly ToolLifecycleEvent[],
): ChatTurn[] {
  const turns: ChatTimelineItem[][] = [];
  const userTurnIndices: number[] = [];
  let current: ChatTimelineItem[] = [];

  for (const [index, message] of messages.entries()) {
    if (message.role === "developer" || message.role === "system") continue;
    if (message.metadata?.["vibeharness.context-note"] === "session-mode") continue;
    if (message.role === "user" && current.length > 0) {
      turns.push(current);
      current = [];
    }
    if (message.role === "user" && current.length === 0) {
      userTurnIndices.push(turns.length);
    }
    current.push({ kind: "message", index, message });
  }

  if (current.length > 0) turns.push(current);

  if (events.length > 0) {
    if (turns.length === 0) turns.push([]);
    const eventItems = events.map((event, index) => ({
      kind: "event" as const,
      index,
      event,
    }));
    const byTurn = new Map<number, ChatTimelineItem[]>();
    for (const item of eventItems) {
      const requestedTurn = Number(item.event.turnIndex);
      let turnIndex: number;
      if (Number.isInteger(requestedTurn) && userTurnIndices.length > 0) {
        if (requestedTurn <= 0) {
          turnIndex = 0;
        } else {
          const clampedUserOffset = Math.max(0, Math.min(userTurnIndices.length - 1, requestedTurn - 1));
          turnIndex = userTurnIndices[clampedUserOffset]!;
        }
      } else if (Number.isInteger(requestedTurn)) {
        turnIndex = Math.max(0, Math.min(turns.length - 1, requestedTurn - 1));
      } else {
        turnIndex = turns.length - 1;
      }
      const bucket = byTurn.get(turnIndex) ?? [];
      bucket.push(item);
      byTurn.set(turnIndex, bucket);
    }
    for (const [turnIndex, items] of byTurn) {
      turns[turnIndex] = orderCurrentTurn([...turns[turnIndex]!, ...items]);
    }
  }

  return turns.map((items, index) => ({
    key: String(firstMessageIndex(items) ?? `event-turn-${index}`),
    items,
  }));
}

/** Rebase current-run events onto the session-wide turn index before merging history. */
export function anchorRunEventsToLatestTurn<T extends ToolLifecycleEvent>(
  events: readonly T[],
  messages: readonly TrajectoryMessage[],
  pinnedTurnIndex?: number,
): T[] {
  const userTurnCount = messages.reduce((count, message) =>
    count + Number(message.role === "user"), 0);
  const latestTurn = typeof pinnedTurnIndex === "number" && Number.isInteger(pinnedTurnIndex) && pinnedTurnIndex > 0
    ? pinnedTurnIndex
    : Math.max(userTurnCount, 1);
  return events.map((event) => ({ ...event, turnIndex: latestTurn }));
}

/** Return the newest conversation turn that contains a tool call or result. */
export function latestToolActivityTurnIndex(turns: readonly ChatTurn[]): number {
  return turns.reduce((latest, turn, turnIndex) =>
    turn.items.some((item) => item.kind === "event"
      && (item.event.type === "tool_start" || item.event.type === "tool_result"))
      ? turnIndex
      : latest, -1);
}

/** Return the newest turn with any reasoning or tool activity. */
export function latestActivityTurnIndex(turns: readonly ChatTurn[]): number {
  return turns.reduce((latest, turn, turnIndex) =>
    turn.items.some((item) => item.kind === "event"
      ? item.event.type === "assistant_reasoning_stream"
        || item.event.type === "tool_start"
        || item.event.type === "tool_result"
        || item.event.type === "plan_updated"
        || item.event.type === "steer_message"
      : Boolean(item.message.reasoning) || Boolean(item.message.toolCalls?.length))
      ? turnIndex
      : latest, -1);
}

/** Keep the waiting line until the current turn receives visible agent activity. */
export function shouldShowWorkingIndicator(
  running: boolean,
  messages: readonly TrajectoryMessage[],
  events: readonly ToolLifecycleEvent[],
): boolean {
  if (!running) return false;
  const latestTurn = groupChatTurns(messages, events).at(-1);
  if (!latestTurn) return true;
  return !latestTurn.items.some((item) => {
    if (item.kind === "message") {
      return (item.message.role === "assistant" && Boolean(
        item.message.content?.trim() || item.message.reasoning?.trim() || item.message.toolCalls?.length,
      )) || item.message.role === "tool";
    }
    if (item.event.type === "tool_start" || item.event.type === "tool_result" || item.event.type === "plan_updated") return true;
    if (item.event.type === "assistant_reasoning_stream" || item.event.type === "reasoning_delta") {
      return typeof item.event.text === "string" && item.event.text.trim().length > 0;
    }
    return (item.event.type === "assistant_stream" || item.event.type === "text_delta")
      && typeof item.event.text === "string"
      && item.event.text.trim().length > 0;
  });
}

function firstMessageIndex(items: readonly ChatTimelineItem[]): number | undefined {
  return items.find((item) => item.kind === "message")?.index;
}

function orderCurrentTurn(items: ChatTimelineItem[]): ChatTimelineItem[] {
  // Keep the turn's opening user prompt pinned at the top of its turn so
  // clock skew or late timestamps never place replies/summaries above it.
  if (items[0]?.kind === "message" && items[0].message.role === "user") {
    return [items[0], ...orderCurrentTurnBody(items.slice(1))];
  }
  return orderCurrentTurnBody(items);
}

function orderCurrentTurnBody(items: ChatTimelineItem[]): ChatTimelineItem[] {
  const callAnchors = new Map<string, { readonly messageOrder: number; readonly callOrder: number }>();
  for (const [order, item] of items.entries()) {
    if (item.kind !== "message" || item.message.role !== "assistant" || !item.message.toolCalls?.length) {
      continue;
    }
    for (const [callOrder, call] of item.message.toolCalls.entries()) {
      if (typeof call.id === "string" && call.id && !callAnchors.has(call.id)) {
        callAnchors.set(call.id, { messageOrder: order, callOrder });
      }
    }
  }

  const anchorFor = (item: ChatTimelineItem) => {
    if (item.kind !== "event") return undefined;
    if (item.event.type !== "tool_start" && item.event.type !== "tool_result") return undefined;
    return typeof item.event.callId === "string" ? callAnchors.get(item.event.callId) : undefined;
  };

  // Resolve timestamps for messages and unanchored events first so anchored
  // tool events never skew neighboring timestamps or sort ties ahead of
  // subsequent assistant reasoning blocks.
  const baseTimestamps: Array<number | undefined> = items.map((item) =>
    anchorFor(item) ? undefined : timestampOf(item));
  const unanchoredIndices = items
    .map((_, index) => index)
    .filter((index) => !anchorFor(items[index]!));
  let cursor = 0;
  while (cursor < unanchoredIndices.length) {
    const itemIndex = unanchoredIndices[cursor]!;
    if (baseTimestamps[itemIndex] !== undefined) {
      cursor += 1;
      continue;
    }
    const start = cursor;
    while (
      cursor < unanchoredIndices.length
      && baseTimestamps[unanchoredIndices[cursor]!] === undefined
    ) {
      cursor += 1;
    }
    const count = cursor - start;
    const previous = start > 0 ? baseTimestamps[unanchoredIndices[start - 1]!] : undefined;
    const next = cursor < unanchoredIndices.length
      ? baseTimestamps[unanchoredIndices[cursor]!]
      : undefined;
    for (let offset = 0; offset < count; offset += 1) {
      const targetIndex = unanchoredIndices[start + offset]!;
      baseTimestamps[targetIndex] = previous !== undefined && next !== undefined
        ? previous + (next - previous) * (offset + 1) / (count + 1)
        : previous !== undefined
          ? previous + offset + 1
          : next !== undefined
            ? next - (count - offset)
            : targetIndex;
    }
  }

  return items
    .map((item, order) => {
      const anchor = anchorFor(item);
      if (anchor) {
        return {
          item,
          order,
          timestamp: baseTimestamps[anchor.messageOrder]!,
          anchorOrder: anchor.messageOrder,
          subOrder: 1 + anchor.callOrder,
        };
      }
      return {
        item,
        order,
        timestamp: baseTimestamps[order]!,
        anchorOrder: item.kind === "message" ? order : Number.MAX_SAFE_INTEGER,
        subOrder: 0,
      };
    })
    .sort((left, right) =>
      left.timestamp - right.timestamp
      || left.anchorOrder - right.anchorOrder
      || left.subOrder - right.subOrder
      || left.order - right.order)
    .map(({ item }) => item);
}

function timestampOf(item: ChatTimelineItem): number | undefined {
  const value = item.kind === "message"
    ? item.message.createdAt
    : item.event.startedAt ?? item.event.receivedAt ?? item.event.finishedAt;

  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}
