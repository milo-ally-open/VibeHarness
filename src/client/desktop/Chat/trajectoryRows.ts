import { readableMcpName } from "./toolDisplayName.js";
import { translate } from "../I18n/i18n.js";
import { mergeToolLifecycleEvents, type ToolLifecycleEvent } from "./toolEvents.js";

export type TrajectoryLane = "input" | "model" | "tool" | "runtime";
export type TrajectoryStatus = "running" | "complete" | "failed" | "info";

export type TrajectoryRow = {
  readonly key: string;
  readonly lane: TrajectoryLane;
  readonly status: TrajectoryStatus;
  readonly label: string;
  readonly summary: string;
  readonly event: ToolLifecycleEvent;
  readonly turnIndex?: number;
  readonly turnStatus?: string;
  readonly turnDurationMs?: number;
  readonly durationMs?: number;
};

export function matchesTrajectoryQuery(row: TrajectoryRow, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  const event = row.event;
  const input = safeSerialize(event.input);
  const fileChanges = Array.isArray(event.fileChanges)
    ? event.fileChanges.map((change) => safeSerialize(change)).join(" ")
    : "";
  const error = event.error && typeof event.error === "object"
    ? text((event.error as { message?: unknown }).message)
    : text(event.error);
  return [
    row.label,
    row.summary,
    text(event.tool),
    text(event.result),
    text(event.text),
    input,
    fileChanges,
    error,
  ].join(" ").slice(0, 60_000).toLocaleLowerCase().includes(needle);
}

function safeSerialize(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

export type TrajectoryTurn = {
  readonly runId: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly model?: string;
  readonly mode?: "default" | "plan" | "goal" | "learn";
  readonly error?: string;
  readonly status?:
    | "completed"
    | "aborted"
    | "error"
    | "interrupted"
    | "budget_exhausted";
};

export type TrajectoryCompaction = {
  readonly id: string;
  readonly startedAt: string;
  readonly providerId: string;
  readonly model?: string;
  readonly status?: "completed" | "failed" | "interrupted";
  readonly mode?: "provider" | "summary";
  readonly endedAt?: string;
  readonly error?: string;
};

export type TrajectoryCheckpoint = {
  readonly id: string;
  readonly runId?: string;
  readonly createdAt: string;
  readonly status: "pending" | "complete" | "restoring" | "restored";
  readonly files: readonly {
    readonly path: string;
    readonly restorable: boolean;
    readonly changed?: boolean;
    readonly added?: number;
    readonly removed?: number;
  }[];
};

export type TrajectoryMessage = {
  readonly role: string;
  readonly content: string;
  readonly createdAt?: string;
  readonly reasoning?: string;
  readonly images?: readonly {
    readonly mimeType: string;
    readonly data: string;
    readonly label?: string;
  }[];
  readonly name?: string;
  readonly toolCallId?: string;
  readonly toolCalls?: readonly {
    readonly id: string;
    readonly name: string;
    readonly arguments: unknown;
  }[];
  readonly isError?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
};

const text = (value: unknown): string => typeof value === "string" ? value : "";

function summarize(event: ToolLifecycleEvent): string {
  if (event.type === "tool_result" || event.type === "tool_start") {
    const changes = Array.isArray(event.fileChanges)
      ? event.fileChanges.filter((change) => change && typeof change === "object") as {
        added?: number;
        removed?: number;
      }[]
      : [];
    const counted = changes.filter((change) =>
      typeof change.added === "number" && typeof change.removed === "number");
    if (counted.length > 0) {
      const added = counted.reduce((sum, change) => sum + (change.added ?? 0), 0);
      const removed = counted.reduce((sum, change) => sum + (change.removed ?? 0), 0);
      return translate("trajectory.fileChanges", { count: changes.length, added, removed });
    }
    const input = event.input;
    if (input && typeof input === "object") {
      const record = input as Record<string, unknown>;
      for (const key of ["path", "file_path", "command", "query", "url", "description"]) {
        if (typeof record[key] === "string") return text(record[key]).split("\n", 1)[0] ?? "";
      }
    }
    return readableMcpName(text(event.tool));
  }
  const value = text(event.text ?? (event.error as { message?: string } | undefined)?.message);
  return value.replace(/\s+/g, " ").trim().slice(0, 120);
}

function describe(event: ToolLifecycleEvent): Pick<TrajectoryRow, "lane" | "label" | "status"> {
  switch (event.type) {
    case "user_message":
      return { lane: "input", label: translate("chat.userInput"), status: "info" };
    case "assistant_reasoning_stream":
      return { lane: "model", label: translate("chat.thinking"), status: event.streaming ? "running" : "complete" };
    case "assistant_stream":
      return { lane: "model", label: translate("chat.modelOutput"), status: "complete" };
    case "tool_start":
      return { lane: "tool", label: event.tool ? readableMcpName(text(event.tool)) : translate("toolCard.tool"), status: "running" };
    case "tool_result":
      return {
        lane: "tool",
        label: event.tool ? readableMcpName(text(event.tool)) : translate("toolCard.tool"),
        status: event.isError === true ? "failed" : "complete",
      };
    case "error":
      return { lane: "runtime", label: translate("main.runError"), status: "failed" };
    case "turn_interrupted":
      return { lane: "runtime", label: translate("trajectory.turnInterrupted"), status: "info" };
    case "turn_budget":
      return { lane: "runtime", label: translate("chat.budget"), status: "info" };
    case "done":
      return { lane: "runtime", label: translate("main.turnComplete"), status: "complete" };
    case "model_fallback":
      return { lane: "runtime", label: translate("trajectory.modelSwitch"), status: "info" };
    case "provider_retry":
      return {
        lane: "runtime",
        label: translate("trajectory.modelRetry"),
        status: event.phase === "recovered"
          ? "complete"
          : event.phase === "stopped"
            ? "failed"
            : "running",
      };
    case "compaction":
      return {
        lane: "runtime",
        label: translate("trajectory.compaction"),
        status: event.status === "failed"
          ? "failed"
          : event.status === "interrupted"
            ? "info"
            : event.status === "completed"
              ? "complete"
              : "running",
      };
    case "checkpoint":
      return {
        lane: "runtime",
        label: translate("trajectory.checkpoint"),
        status: event.status === "complete" || event.status === "restored" ? "complete" : "running",
      };
    default:
      return { lane: "runtime", label: text(event.type) || translate("trajectory.runtimeEvent"), status: "info" };
  }
}

function eventTime(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function userTurnAt(
  timestamp: number | undefined,
  messages: readonly TrajectoryMessage[],
  fallbackTurn: number,
): number {
  const userCount = messages.reduce((count, message) => count + Number(message.role === "user"), 0);
  if (timestamp !== undefined) {
    let latestUserTurn = 0;
    let userTurn = 0;
    for (const message of messages) {
      if (message.role !== "user") continue;
      userTurn += 1;
      const createdAt = eventTime(message.createdAt);
      if (createdAt !== undefined && createdAt <= timestamp) latestUserTurn = userTurn;
    }
    if (latestUserTurn > 0) return latestUserTurn;
  }
  return Math.max(1, Math.min(fallbackTurn, Math.max(userCount, 1)));
}

function journalTurnAt(
  timestamp: number | undefined,
  turns: readonly TrajectoryTurn[],
  userTurnIndex: number | undefined,
  userTurnCount: number,
): TrajectoryTurn | undefined {
  if (timestamp !== undefined) {
    const matching = turns.find((turn) => {
      const startedAt = eventTime(turn.startedAt);
      const endedAt = eventTime(turn.endedAt);
      return startedAt !== undefined && startedAt <= timestamp
        && (endedAt === undefined || timestamp <= endedAt);
    });
    if (matching) return matching;
  }
  // Index-based association is safe only for the common one-run-per-user-turn
  // shape. For old/incomplete journals, an index can silently attach a later
  // user turn to an unrelated earlier run.
  return turns.length === userTurnCount && userTurnIndex !== undefined
    ? turns[userTurnIndex - 1]
    : undefined;
}

export function buildTrajectoryRows(events: readonly ToolLifecycleEvent[]): TrajectoryRow[] {
  // Internal model-loop markers are not user-visible work. The user turn is
  // the conversation boundary; model requests and tool calls stay inside it.
  return mergeToolLifecycleEvents(events)
    .filter((event) => event.type !== "iteration" && event.type !== "plan_updated")
    .map((event, index) => {
      const details = describe(event);
      const startedAt = typeof event.startedAt === "number" ? event.startedAt : undefined;
      const finishedAt = typeof event.finishedAt === "number" ? event.finishedAt : undefined;
      return {
        key: typeof event.callId === "string" ? event.callId : `${event.type}-${index}`,
        ...details,
        summary: summarize(event),
        event,
        ...(typeof event.turnIndex === "number" ? { turnIndex: event.turnIndex } : {}),
        ...(startedAt !== undefined && finishedAt !== undefined
          ? { durationMs: Math.max(0, finishedAt - startedAt) }
          : {}),
      };
    });
}

export function buildPersistedTrajectoryRows(
  messages: readonly TrajectoryMessage[],
  turns: readonly TrajectoryTurn[] = [],
  markers: {
    readonly compactions?: readonly TrajectoryCompaction[];
    readonly checkpoints?: readonly TrajectoryCheckpoint[];
  } = {},
): TrajectoryRow[] {
  const events: ToolLifecycleEvent[] = [];
  const calls = new Map<string, { name: string; input: unknown }>();
  let messageTurn = 0;
  let activeTurn = messages.some((message) => message.role === "user")
    && messages.find((message) => message.metadata?.["vibeharness.context-note"] !== "session-mode")?.role !== "user"
    ? 0
    : 1;

  const add = (event: ToolLifecycleEvent) => {
    events.push({ ...event, turnIndex: activeTurn });
  };

  for (const message of messages) {
    if (message.metadata?.["vibeharness.context-note"] === "session-mode") continue;
    const messageTime = message.createdAt ? Date.parse(message.createdAt) : Number.NaN;
    const timestamp = Number.isFinite(messageTime) ? messageTime : undefined;
    if (message.role === "user") {
      messageTurn += 1;
      // User messages are the authoritative conversation-round boundaries.
      // The journal may be missing or shorter in older/recovered sessions;
      // capping this index to its length collapses later activity into turn 1.
      activeTurn = messageTurn;
      add({
        type: "user_message",
        text: message.content,
        ...(timestamp === undefined ? {} : { receivedAt: timestamp }),
      });
      continue;
    }

    if (message.role === "assistant") {
      if (message.reasoning) {
        add({
          type: "assistant_reasoning_stream",
          text: message.reasoning,
          streaming: false,
          ...(timestamp === undefined ? {} : { receivedAt: timestamp }),
        });
      }
      if (message.content) add({
        type: "assistant_stream",
        text: message.content,
        ...(timestamp === undefined ? {} : { receivedAt: timestamp }),
      });
      for (const call of message.toolCalls ?? []) {
        calls.set(call.id, { name: call.name, input: call.arguments });
        add({
          type: "tool_start",
          callId: call.id,
          tool: call.name,
          input: call.arguments,
          ...(timestamp === undefined ? {} : { receivedAt: timestamp }),
        });
      }
      continue;
    }

    if (message.role === "tool" && message.toolCallId) {
      const call = calls.get(message.toolCallId);
      add({
        type: "tool_result",
        callId: message.toolCallId,
        tool: message.name ?? call?.name,
        input: call?.input,
        result: message.content,
        ...(message.images?.length ? { images: message.images } : {}),
        isError: message.isError,
        ...(timestamp === undefined ? {} : { receivedAt: timestamp }),
      });
    }
  }

  for (const [index, turn] of turns.entries()) {
    if (!turn.status || turn.status === "completed") continue;
    const endedAt = turn.endedAt ? Date.parse(turn.endedAt) : Number.NaN;
    const interrupted = turn.status === "interrupted" || turn.status === "aborted";
    const message = turn.error
      ?? (turn.status === "budget_exhausted"
        ? translate("trajectory.budgetExhaustedMsg")
        : interrupted
          ? translate("trajectory.appInterruptedMsg")
          : translate("trajectory.turnFailedMsg"));
    events.push({
      type: interrupted ? "turn_interrupted" : "error",
      text: message,
      turnStatus: turn.status,
      error: interrupted ? undefined : { message },
      ...(Number.isFinite(endedAt) ? { receivedAt: endedAt } : {}),
      turnIndex: userTurnAt(
        Number.isFinite(endedAt) ? endedAt : eventTime(turn.startedAt),
        messages,
        index + 1,
      ),
    });
  }

  for (const compaction of markers.compactions ?? []) {
    const startedAt = Date.parse(compaction.startedAt);
    const turnIndex = turns.findIndex((turn) => {
      const start = Date.parse(turn.startedAt);
      const end = turn.endedAt ? Date.parse(turn.endedAt) : Number.POSITIVE_INFINITY;
      return Number.isFinite(start) && startedAt >= start && startedAt <= end;
    });
    events.push({
      type: "compaction",
      id: compaction.id,
      status: compaction.status,
      mode: compaction.mode,
      providerId: compaction.providerId,
      model: compaction.model,
      error: compaction.error,
      text: compaction.mode === "provider"
        ? translate("trajectory.providerCompaction")
        : compaction.mode === "summary"
          ? translate("trajectory.summaryCompaction")
          : translate("trajectory.compactionRecord"),
      ...(Number.isFinite(startedAt) ? { startedAt } : {}),
      ...(Number.isFinite(startedAt) ? { receivedAt: startedAt } : {}),
      ...(compaction.endedAt && Number.isFinite(Date.parse(compaction.endedAt))
        ? { finishedAt: Date.parse(compaction.endedAt) }
        : {}),
      turnIndex: userTurnAt(
        Number.isFinite(startedAt) ? startedAt : undefined,
        messages,
        turnIndex < 0 ? 1 : turnIndex + 1,
      ),
    });
  }

  for (const checkpoint of markers.checkpoints ?? []) {
    const turnIndex = checkpoint.runId
      ? turns.findIndex((turn) => turn.runId === checkpoint.runId)
      : -1;
    const changedFiles = checkpoint.files.filter((file) => file.changed !== false);
    if (changedFiles.length === 0) continue;
    const paths = changedFiles.map((file) => file.path);
    const lineStats = changedFiles.filter((file) =>
      typeof file.added === "number" && typeof file.removed === "number");
    const addedLines = lineStats.reduce((sum, file) => sum + (file.added ?? 0), 0);
    const removedLines = lineStats.reduce((sum, file) => sum + (file.removed ?? 0), 0);
    const lineSummary = lineStats.length
      ? translate("trajectory.checkpointLineSummary", { added: addedLines, removed: removedLines })
      : "";
    events.push({
      type: "checkpoint",
      id: checkpoint.id,
      status: checkpoint.status,
      files: changedFiles,
      text: translate("trajectory.checkpointSummary", { count: paths.length, lineSummary }),
      ...(Number.isFinite(Date.parse(checkpoint.createdAt))
        ? { receivedAt: Date.parse(checkpoint.createdAt) }
        : {}),
      turnIndex: userTurnAt(
        eventTime(checkpoint.createdAt),
        messages,
        turnIndex < 0 ? 1 : turnIndex + 1,
      ),
    });
  }

  const hasTimestampedTranscript = messages.length > 0
    && messages.every((message) => message.createdAt !== undefined
      && Number.isFinite(Date.parse(message.createdAt)));
  const orderedEvents = hasTimestampedTranscript
    ? events.map((event, index) => ({ event, index })).sort((left, right) => {
      const leftTime = typeof left.event.startedAt === "number"
        ? left.event.startedAt
        : typeof left.event.receivedAt === "number"
          ? left.event.receivedAt
        : Number.POSITIVE_INFINITY;
      const rightTime = typeof right.event.startedAt === "number"
        ? right.event.startedAt
        : typeof right.event.receivedAt === "number"
          ? right.event.receivedAt
        : Number.POSITIVE_INFINITY;
      return leftTime - rightTime || left.index - right.index;
    }).map(({ event }) => event)
    : events;

  return buildTrajectoryRows(orderedEvents).map((row, index) => {
    const turn = journalTurnAt(
      eventTime(row.event.startedAt) ?? eventTime(row.event.receivedAt),
      turns,
      row.turnIndex,
      messages.reduce((count, message) => count + Number(message.role === "user"), 0),
    );
    const durationMs = turn?.endedAt
      ? Math.max(0, Date.parse(turn.endedAt) - Date.parse(turn.startedAt))
      : undefined;
    return {
      ...row,
      key: `history-${index}-${row.key}`,
      ...(turn?.status === undefined ? {} : { turnStatus: turn.status }),
      ...(durationMs === undefined || !Number.isFinite(durationMs)
        ? {}
        : { turnDurationMs: durationMs }),
    };
  });
}
