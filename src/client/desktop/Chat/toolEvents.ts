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

/** Keep one run's thoughts and tool calls in a single activity summary. */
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
    // ReAct emits one marker before each model iteration. Use it as a visual
    // boundary so a later thought/tool batch does not get swallowed into the
    // first collapsed activity card. The marker itself stays invisible.
    if (event.type === "iteration") {
      flush();
      continue;
    }
    // Assistant text is rendered as the final reply by ChatTimeline. Keep it
    // outside the collapsible activity block, but do not let auxiliary runtime
    // events (retry, permission, completion, and similar markers) split the
    // thought/tool summary into separate blocks.
    if (event.type === "assistant_stream" || event.type === "text_delta") {
      flush();
      items.push({
        kind: "event",
        key: `event:${String(event.callId ?? event.type)}:${items.length}`,
        event,
      });
      continue;
    }
    activity.push(event);
  }

  flush();
  return items;
}

/** Fold a tool's start/result pair into one timeline row while preserving event order. */
export function mergeToolLifecycleEvents(
  events: readonly ToolLifecycleEvent[],
  options: { readonly closeUnfinished?: boolean } = {},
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
          ...event,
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
          ...event,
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

    // A terminal run event is authoritative: a tool start without a matching
    // result must stop looking active in the timeline. Surface it as a failed
    // call so users can distinguish a missing result from a still-running tool.
    if (event.type === "done" || event.type === "error") {
      for (const [callId, startIndex] of starts) {
        const start = merged[startIndex];
        if (!start) continue;
        merged[startIndex] = {
          ...start,
          type: "tool_result",
          isError: true,
          result: event.type === "error"
            ? "Agent run ended before a tool result was recorded."
            : "Agent run completed before a tool result was recorded.",
          finishedAt: event.receivedAt,
          interrupted: true,
        };
        starts.delete(callId);
      }
    }

    merged.push(event);
  }

  if (options.closeUnfinished) {
    for (const [callId, startIndex] of starts) {
      const start = merged[startIndex];
      if (!start) continue;
      merged[startIndex] = {
        ...start,
        type: "tool_result",
        isError: true,
        result: "No tool result was recorded before this run ended or the session was reopened.",
        interrupted: true,
      };
      starts.delete(callId);
    }
  }

  return merged;
}

/** Remove live assistant blocks already present in the current persisted turn. */
export function removePersistedAssistantDuplicates(
  messages: readonly { readonly role: string; readonly content: string; readonly reasoning?: string }[],
  events: readonly ToolLifecycleEvent[],
): ToolLifecycleEvent[] {
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  if (lastUserIndex < 0) return [...events];

  const persistedCounts = new Map<string, number>();
  for (const message of messages.slice(lastUserIndex + 1)) {
    if (message.role !== "assistant") continue;
    if (message.content) {
      const key = `assistant_stream:${message.content}`;
      persistedCounts.set(key, (persistedCounts.get(key) ?? 0) + 1);
    }
    if (message.reasoning) {
      const key = `assistant_reasoning_stream:${message.reasoning}`;
      persistedCounts.set(key, (persistedCounts.get(key) ?? 0) + 1);
    }
  }
  if (persistedCounts.size === 0) return [...events];

  return events.filter((event) => {
    if ((event.type !== "assistant_stream" && event.type !== "assistant_reasoning_stream")
      || event.streaming === true) return true;
    const content = typeof event.text === "string" ? event.text : "";
    const key = `${event.type}:${content}`;
    const matches = persistedCounts.get(key) ?? 0;
    if (matches === 0) return true;
    if (matches === 1) persistedCounts.delete(key);
    else persistedCounts.set(key, matches - 1);
    return false;
  });
}

/**
 * Keep completed tool rows from the durable transcript while a later turn is
 * running. Live SSE is authoritative for a call that has not been persisted yet.
 */
export function combinePersistedAndLiveToolEvents(
  persisted: readonly ToolLifecycleEvent[],
  live: readonly ToolLifecycleEvent[],
  options: {
    readonly preferPersistedOutcomes?: boolean;
    readonly discardUnmatchedLiveTools?: boolean;
  } = {},
): ToolLifecycleEvent[] {
  return [...persisted, ...filterPersistedToolDuplicates(persisted, live, options)];
}

/**
 * Drop live tool rows already represented by the durable transcript. Call IDs
 * are preferred, but some providers rewrite IDs while serializing tool calls;
 * after a turn is saved, the latest transcript turn is authoritative by tool
 * name and arguments as well.
 */
export function filterPersistedToolDuplicates(
  persisted: readonly ToolLifecycleEvent[],
  live: readonly ToolLifecycleEvent[],
  options: {
    readonly preferPersistedOutcomes?: boolean;
    readonly discardUnmatchedLiveTools?: boolean;
  } = {},
): ToolLifecycleEvent[] {
  const latestTurn = persisted.reduce((latest, event) =>
    (event.type === "tool_start" || event.type === "tool_result")
      && typeof event.turnIndex === "number"
      ? Math.max(latest, event.turnIndex)
      : latest, 0);
  const authoritative = options.preferPersistedOutcomes === false
    ? []
    : options.preferPersistedOutcomes && latestTurn > 0
      ? persisted.filter((event) => event.turnIndex === latestTurn)
      : persisted;
  const persistedKeys = new Set(authoritative
    .filter((event) => (event.type === "tool_start" || event.type === "tool_result")
      && typeof event.callId === "string")
    .map((event) => `${event.type}:${event.callId}`));
  const currentLive = live.filter((event) => {
    if ((event.type !== "tool_start" && event.type !== "tool_result")
      || typeof event.callId !== "string") return true;
    return !persistedKeys.has(`${event.type}:${event.callId}`);
  });

  if (!options.preferPersistedOutcomes) return currentLive;
  if (options.discardUnmatchedLiveTools) {
    return currentLive.filter((event) =>
      event.type !== "tool_start" && event.type !== "tool_result");
  }
  const persistedToolEvents = persisted.filter((event) =>
    (event.type === "tool_start" || event.type === "tool_result")
      && typeof event.tool === "string"
      && event.input !== undefined);
  if (latestTurn === 0) return currentLive;

  const signature = (event: ToolLifecycleEvent) => {
    if ((event.type !== "tool_start" && event.type !== "tool_result")
      || typeof event.tool !== "string" || event.input === undefined) return undefined;
    return `${event.type}:${event.tool}:${stableSerialize(event.input)}`;
  };
  const represented = new Map<string, number>();
  for (const event of persistedToolEvents) {
    if (event.turnIndex !== latestTurn) continue;
    const key = signature(event);
    if (key) represented.set(key, (represented.get(key) ?? 0) + 1);
  }

  return currentLive.filter((event) => {
    const key = signature(event);
    if (!key) return true;
    const count = represented.get(key) ?? 0;
    if (count === 0) return true;
    if (count === 1) represented.delete(key);
    else represented.set(key, count - 1);
    return false;
  });
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? String(value);
}
