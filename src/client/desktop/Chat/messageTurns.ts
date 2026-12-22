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
  let current: ChatTimelineItem[] = [];

  for (const [index, message] of messages.entries()) {
    if (message.metadata?.["vibeharness.context-note"] === "session-mode") continue;
    if (message.role === "user" && current.length > 0) {
      turns.push(current);
      current = [];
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
      const turnIndex = Number.isInteger(requestedTurn)
        ? Math.max(0, Math.min(turns.length - 1, requestedTurn - 1))
        : turns.length - 1;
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
): T[] {
  const userTurnCount = messages.reduce((count, message) =>
    count + Number(message.role === "user"), 0);
  const latestTurn = Math.max(userTurnCount, 1);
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

function firstMessageIndex(items: readonly ChatTimelineItem[]): number | undefined {
  return items.find((item) => item.kind === "message")?.index;
}

function orderCurrentTurn(items: ChatTimelineItem[]): ChatTimelineItem[] {
  const ordered = items.map((item, order) => ({ item, order, timestamp: timestampOf(item) }));
  let cursor = 0;
  while (cursor < ordered.length) {
    if (ordered[cursor]?.timestamp !== undefined) {
      cursor += 1;
      continue;
    }
    const start = cursor;
    while (cursor < ordered.length && ordered[cursor]?.timestamp === undefined) cursor += 1;
    const count = cursor - start;
    const previous = start > 0 ? ordered[start - 1]?.timestamp : undefined;
    const next = cursor < ordered.length ? ordered[cursor]?.timestamp : undefined;
    for (let offset = 0; offset < count; offset += 1) {
      const entry = ordered[start + offset]!;
      const timestamp = previous !== undefined && next !== undefined
        ? previous + (next - previous) * (offset + 1) / (count + 1)
        : previous !== undefined
          ? previous + offset + 1
          : next !== undefined
            ? next - (count - offset)
            : entry.order;
      ordered[start + offset] = { ...entry, timestamp };
    }
  }
  return ordered
    .sort((left, right) => left.timestamp! - right.timestamp! || left.order - right.order)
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
