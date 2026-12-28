export interface SteerTimelineItem {
  readonly type?: string;
  readonly queueId?: string;
  readonly text?: string;
  readonly status?: string;
  readonly receivedAt?: number;
  readonly [key: string]: unknown;
}

export interface SteerTimelineMessage {
  readonly queueId: string;
  readonly text: string;
  readonly receivedAt: number;
}

export interface SteerTimelineMessageItem extends SteerTimelineItem {
  readonly type: "steer_message";
  readonly queueId: string;
  readonly text: string;
  readonly status: "queued" | "delivered";
  readonly receivedAt: number;
}

/** Add an accepted steer to the live conversation immediately, without duplicating an early delivery event. */
export function appendQueuedSteerMessage<T extends SteerTimelineItem>(
  events: readonly T[],
  input: SteerTimelineMessage,
): Array<T | SteerTimelineMessageItem> {
  const existing = events.find((event) => event.type === "steer_message" && event.queueId === input.queueId);
  if (existing) return [...events];
  return [...events, {
    type: "steer_message",
    queueId: input.queueId,
    text: input.text,
    status: "queued",
    receivedAt: input.receivedAt,
  }];
}

/** Place the delivered steer after the tool boundary at which the backend inserted it. */
export function markSteerMessageDelivered<T extends SteerTimelineItem>(
  events: readonly T[],
  input: SteerTimelineMessage,
): Array<T | SteerTimelineMessageItem> {
  const match = events.find((event) => event.type === "steer_message" && event.queueId === input.queueId);
  const withoutMatch = events.filter((event) => !(event.type === "steer_message" && event.queueId === input.queueId));
  return [...withoutMatch, {
    ...(match ?? {}),
    type: "steer_message",
    queueId: input.queueId,
    text: input.text || match?.text || "",
    status: "delivered",
    receivedAt: input.receivedAt,
  }];
}

/** Replace an optimistic client key with the server-assigned queue ID without duplicating a fast delivery event. */
export function reconcileQueuedSteerMessage<T extends SteerTimelineItem>(
  events: readonly T[],
  optimisticQueueId: string,
  queueId: string,
): T[] {
  const optimistic = events.find((event) => event.type === "steer_message" && event.queueId === optimisticQueueId);
  const serverItemExists = events.some((event) => event.type === "steer_message" && event.queueId === queueId);
  return [
    ...events
      .filter((event) => !(event.type === "steer_message" && event.queueId === optimisticQueueId))
      .map((event) => event),
    ...(!optimistic || serverItemExists ? [] : [{ ...optimistic, queueId } as T]),
  ];
}
