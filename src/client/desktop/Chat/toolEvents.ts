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

/** Group the complete Agent execution for one user message, through its final reply. */
export function groupToolActivityEvents(
  events: readonly ToolLifecycleEvent[],
): ToolActivityTimelineItem[] {
  const internalTypes = new Set([
    "iteration",
    "usage",
    "usage_estimate",
    "tool_call_progress",
    "done",
  ]);
  const visible = events.filter((event) => !internalTypes.has(String(event.type ?? "")));
  if (visible.length === 0) return [];
  const items: ToolActivityTimelineItem[] = [];
  let segment: ToolLifecycleEvent[] = [];

  const flushSegment = () => {
    if (segment.length === 0) return;
    const hasAgentActivity = segment.some((event) =>
      event.type === "assistant_reasoning_stream"
      || event.type === "tool_start"
      || event.type === "tool_result"
      || event.type === "steer_message");
    if (hasAgentActivity) {
      items.push({
        kind: "activity",
        key: items.length === 0 ? "activity:user-turn" : `activity:user-turn:${items.length}`,
        events: segment,
      });
    } else {
      for (const [index, event] of segment.entries()) {
        items.push({
          kind: "event",
          key: `event:${String(event.callId ?? event.type)}:${items.length + index}`,
          event,
        });
      }
    }
    segment = [];
  };

  for (const event of visible) {
    if (event.type === "compaction") {
      flushSegment();
      const id = compactionEventId(event);
      items.push({
        kind: "event",
        key: `compaction:${id ?? items.length}`,
        event,
      });
      continue;
    }
    segment.push(event);
  }
  flushSegment();
  return items;
}

function compactionEventId(event: ToolLifecycleEvent): string | undefined {
  if (typeof event.id === "string" && event.id) return event.id;
  if (typeof event.compactionId === "string" && event.compactionId) return event.compactionId;
  return undefined;
}

function classifyCompactionEvent(event: ToolLifecycleEvent): {
  readonly phase: "start" | "end";
  readonly status: "running" | "completed" | "failed" | "interrupted";
  readonly id?: string;
} | null {
  const type = String(event.type ?? "");
  if (type !== "compaction"
    && type !== "compaction_started"
    && type !== "compaction_completed"
    && type !== "compaction_failed"
    && type !== "compaction_status") {
    return null;
  }
  const id = compactionEventId(event);
  if (type === "compaction_started") {
    return { phase: "start", status: "running", ...(id ? { id } : {}) };
  }
  if (type === "compaction_failed") {
    return { phase: "end", status: "failed", ...(id ? { id } : {}) };
  }
  if (type === "compaction_completed") {
    const status = event.status === "failed" || Boolean(event.error)
      ? "failed"
      : event.status === "interrupted"
        ? "interrupted"
        : "completed";
    return { phase: "end", status, ...(id ? { id } : {}) };
  }
  const rawStatus = typeof event.status === "string"
    ? event.status
    : typeof event.phase === "string"
      ? event.phase
      : undefined;
  if (rawStatus === "failed" || Boolean(event.error)) {
    return { phase: "end", status: "failed", ...(id ? { id } : {}) };
  }
  if (rawStatus === "interrupted") {
    return { phase: "end", status: "interrupted", ...(id ? { id } : {}) };
  }
  if (rawStatus === "completed") {
    return { phase: "end", status: "completed", ...(id ? { id } : {}) };
  }
  return { phase: "start", status: "running", ...(id ? { id } : {}) };
}

/** Fold a tool's start/result pair into one timeline row while preserving event order. */
export function mergeToolLifecycleEvents(
  events: readonly ToolLifecycleEvent[],
  options: { readonly closeUnfinished?: boolean } = {},
): ToolLifecycleEvent[] {
  const merged: ToolLifecycleEvent[] = [];
  const starts = new Map<string, number>();
  const compactions = new Map<string, number>();

  for (const event of events) {
    // Token/progress telemetry can arrive between text chunks. It must not
    // split one streamed assistant answer into many visible message bubbles.
    if (event.type === "usage_estimate"
      || event.type === "usage"
      || event.type === "tool_call_progress"
      || event.type === "iteration") continue;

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

    const compaction = classifyCompactionEvent(event);
    if (compaction) {
      if (compaction.phase === "start") {
        const normalized: ToolLifecycleEvent = {
          ...event,
          type: "compaction",
          ...(compaction.id ? { id: compaction.id } : {}),
          status: "running",
          startedAt: event.startedAt ?? event.receivedAt,
        };
        if (compaction.id && compactions.has(compaction.id)) {
          const existingIndex = compactions.get(compaction.id)!;
          merged[existingIndex] = { ...merged[existingIndex], ...normalized };
        } else {
          if (compaction.id) compactions.set(compaction.id, merged.length);
          merged.push(normalized);
        }
        continue;
      }
      if (compaction.id && compactions.has(compaction.id)) {
        const startIndex = compactions.get(compaction.id)!;
        const start = merged[startIndex];
        merged[startIndex] = {
          ...start,
          ...event,
          type: "compaction",
          id: compaction.id,
          status: compaction.status,
          startedAt: start?.startedAt,
          finishedAt: event.finishedAt ?? event.receivedAt,
        };
        compactions.delete(compaction.id);
        continue;
      }
      merged.push({
        ...event,
        type: "compaction",
        ...(compaction.id ? { id: compaction.id } : {}),
        status: compaction.status,
        finishedAt: event.finishedAt ?? event.receivedAt,
      });
      continue;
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
      for (const [compactionId, startIndex] of compactions) {
        const start = merged[startIndex];
        if (!start) continue;
        merged[startIndex] = {
          ...start,
          status: event.type === "error" ? "failed" : "completed",
          finishedAt: event.receivedAt,
        };
        compactions.delete(compactionId);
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
    for (const [compactionId, startIndex] of compactions) {
      const start = merged[startIndex];
      if (!start) continue;
      merged[startIndex] = {
        ...start,
        status: "failed",
      };
      compactions.delete(compactionId);
    }
    const last = merged.at(-1);
    if ((last?.type === "assistant_reasoning_stream" || last?.type === "assistant_stream")
      && last.streaming === true) {
      merged[merged.length - 1] = { ...last, streaming: false };
    }
  }

  return merged;
}

/** Remove live assistant blocks already present in their persisted user turn. */
export function removePersistedAssistantDuplicates(
  messages: readonly {
    readonly role: string;
    readonly content: string;
    readonly reasoning?: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }[],
  events: readonly ToolLifecycleEvent[],
): ToolLifecycleEvent[] {
  const countsByTurn = new Map<number, Map<string, number>>();
  let turnIndex = 0;

  for (const message of messages) {
    if (message.metadata?.["vibeharness.context-note"] === "session-mode") continue;
    if (message.role === "user") {
      turnIndex += 1;
      continue;
    }
    if (turnIndex === 0 || message.role !== "assistant") continue;
    let persistedCounts = countsByTurn.get(turnIndex);
    if (!persistedCounts) {
      persistedCounts = new Map<string, number>();
      countsByTurn.set(turnIndex, persistedCounts);
    }
    if (message.content) {
      const key = `assistant_stream:${message.content}`;
      persistedCounts.set(key, (persistedCounts.get(key) ?? 0) + 1);
    }
    if (message.reasoning) {
      const key = `assistant_reasoning_stream:${message.reasoning}`;
      persistedCounts.set(key, (persistedCounts.get(key) ?? 0) + 1);
    }
  }
  if (turnIndex === 0 || countsByTurn.size === 0) return [...events];
  const latestTurn = turnIndex;

  return events.filter((event) => {
    if ((event.type !== "assistant_stream" && event.type !== "assistant_reasoning_stream")
      || event.streaming === true) return true;
    const targetTurn = typeof event.turnIndex === "number" && Number.isInteger(event.turnIndex)
      ? event.turnIndex
      : latestTurn;
    const persistedCounts = countsByTurn.get(targetTurn);
    if (!persistedCounts) return true;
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
  } = {},
): ToolLifecycleEvent[] {
  const latestTurn = persisted.reduce((latest, event) =>
    (event.type === "tool_start" || event.type === "tool_result")
      && typeof event.turnIndex === "number"
      ? Math.max(latest, event.turnIndex)
      : latest, 0);
  // Exact call IDs reconcile duplicate SSE and durable rows within one turn.
  // Providers may reuse call IDs across turns, so include the user-turn index
  // in the identity to keep an older match from hiding a new live tool call.
  // Signature-based reconciliation still depends on persisted outcomes being final.
  const persistedKeys = new Set(persisted
    .filter((event) => (event.type === "tool_start" || event.type === "tool_result")
      && typeof event.callId === "string")
    .map((event) => `${event.turnIndex ?? latestTurn}:${event.type}:${event.callId}`));
  const persistedCompletedCalls = new Set(persisted
    .filter((event) => event.type === "tool_result" && typeof event.callId === "string")
    .map((event) => `${event.turnIndex ?? latestTurn}:${event.callId}`));
  const persistedTerminalCompactions = new Set<string>();
  const persistedRunningCompactions = new Set<string>();
  for (const event of persisted) {
    const compaction = classifyCompactionEvent(event);
    if (!compaction?.id) continue;
    if (compaction.phase === "end") {
      persistedTerminalCompactions.add(compaction.id);
    } else {
      persistedRunningCompactions.add(compaction.id);
    }
  }
  const currentLive = live.filter((event) => {
    const compaction = classifyCompactionEvent(event);
    if (compaction?.id) {
      if (persistedTerminalCompactions.has(compaction.id)) return false;
      if (compaction.phase === "start" && persistedRunningCompactions.has(compaction.id)) return false;
      return true;
    }
    if ((event.type !== "tool_start" && event.type !== "tool_result")
      || typeof event.callId !== "string") return true;
    const turnIndex = typeof event.turnIndex === "number" ? event.turnIndex : latestTurn;
    if (event.type === "tool_start" && persistedCompletedCalls.has(`${turnIndex}:${event.callId}`)) {
      return false;
    }
    return !persistedKeys.has(`${turnIndex}:${event.type}:${event.callId}`);
  });

  if (!options.preferPersistedOutcomes) return currentLive;
  const persistedToolEvents = persisted.filter((event) =>
    (event.type === "tool_start" || event.type === "tool_result")
      && typeof event.tool === "string"
      && event.input !== undefined);

  const signature = (event: ToolLifecycleEvent) => {
    if ((event.type !== "tool_start" && event.type !== "tool_result")
      || typeof event.tool !== "string" || event.input === undefined) return undefined;
    return `${event.type}:${event.tool}:${stableSerialize(event.input)}`;
  };
  const represented = new Map<string, number>();
  for (const event of persistedToolEvents) {
    const turnIndex = event.turnIndex ?? latestTurn;
    const key = signature(event);
    if (key) {
      const turnKey = `${turnIndex}:${key}`;
      represented.set(turnKey, (represented.get(turnKey) ?? 0) + 1);
    }
  }

  return currentLive.filter((event) => {
    const key = signature(event);
    if (!key) return true;
    // Live events are anchored to the current user turn. A matching tool and
    // input from an earlier turn must never consume the current turn's event.
    const turnKey = `${event.turnIndex ?? latestTurn}:${key}`;
    const count = represented.get(turnKey) ?? 0;
    if (count === 0) return true;
    if (count === 1) represented.delete(turnKey);
    else represented.set(turnKey, count - 1);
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
