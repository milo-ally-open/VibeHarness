export type ToolLifecycleEvent = Record<string, unknown> & {
  readonly type?: string;
  readonly callId?: string;
};

export type ToolActivityTimelineItem =
  | {
    readonly kind: "activity";
    readonly key: string;
    readonly events: readonly ToolLifecycleEvent[];
  }
  | {
    readonly kind: "event";
    readonly key: string;
    readonly event: ToolLifecycleEvent;
  };

/** Group adjacent reasoning and tool events like the reference chat timeline. */
export function groupToolActivityEvents(
  events: readonly ToolLifecycleEvent[],
): ToolActivityTimelineItem[] {
  const items: ToolActivityTimelineItem[] = [];
  let activity: ToolLifecycleEvent[] = [];

  const flush = () => {
    if (activity.length === 0) return;
    items.push({
      kind: "activity",
      key: `activity:${String(activity[0]?.callId ?? items.length)}`,
      events: activity,
    });
    activity = [];
  };

  for (const event of events) {
    if (event.type === "assistant_reasoning_stream"
      || event.type === "tool_start"
      || event.type === "tool_result") {
      activity.push(event);
      continue;
    }
    flush();
    items.push({
      kind: "event",
      key: `event:${String(event.callId ?? event.type)}:${items.length}`,
      event,
    });
  }

  flush();
  return items;
}

/** Fold a tool's start/result pair into one timeline row while preserving event order. */
export function mergeToolLifecycleEvents(
  events: readonly ToolLifecycleEvent[],
): ToolLifecycleEvent[] {
  const merged: ToolLifecycleEvent[] = [];
  const starts = new Map<string, number>();

  for (const event of events) {
    const previous = merged.at(-1);
    if (previous?.type === "assistant_reasoning_stream"
      && event.type !== "reasoning_delta") {
      merged[merged.length - 1] = { ...previous, streaming: false };
    }
    if (previous?.type === "assistant_stream"
      && previous.streaming === true
      && event.type !== "text_delta") {
      merged[merged.length - 1] = { ...previous, streaming: false };
    }

    if (event.type === "text_delta") {
      const previous = merged.at(-1);
      if (previous?.type === "assistant_stream") {
        merged[merged.length - 1] = {
          ...previous,
          text: `${String(previous.text ?? "")}${String(event.text ?? "")}`,
          streaming: true,
        };
      } else {
        merged.push({
          type: "assistant_stream",
          text: String(event.text ?? ""),
          streaming: true,
        });
      }
      continue;
    }

    if (event.type === "reasoning_delta") {
      const previousReasoning = merged.at(-1);
      if (previousReasoning?.type === "assistant_reasoning_stream") {
        merged[merged.length - 1] = {
          ...previousReasoning,
          text: `${String(previousReasoning.text ?? "")}${String(event.text ?? "")}`,
          streaming: true,
        };
      } else {
        merged.push({
          type: "assistant_reasoning_stream",
          text: String(event.text ?? ""),
          streaming: true,
        });
      }
      continue;
    }

    if (event.type === "tool_start" && typeof event.callId === "string") {
      starts.set(event.callId, merged.length);
      merged.push({ ...event, startedAt: event.receivedAt });
      continue;
    }

    if (event.type === "file_changed" && typeof event.callId === "string") {
      const startIndex = starts.get(event.callId);
      if (startIndex !== undefined) {
        const current = merged[startIndex]!;
        const fileChanges = Array.isArray(current.fileChanges)
          ? current.fileChanges
          : [];
        merged[startIndex] = {
          ...current,
          fileChanges: [...fileChanges, {
            path: event.path,
            operation: event.operation,
            ...(typeof event.added === "number" ? { added: event.added } : {}),
            ...(typeof event.removed === "number" ? { removed: event.removed } : {}),
          }],
        };
        continue;
      }
    }

    if (event.type === "tool_result" && typeof event.callId === "string") {
      const startIndex = starts.get(event.callId);
      if (startIndex !== undefined) {
        merged[startIndex] = {
          ...merged[startIndex],
          ...event,
          startedAt: merged[startIndex]?.startedAt,
          finishedAt: event.receivedAt,
        };
        starts.delete(event.callId);
        continue;
      }
    }

    merged.push(event);
  }

  return merged;
}
