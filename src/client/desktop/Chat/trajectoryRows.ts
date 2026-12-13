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
  readonly durationMs?: number;
};

export type TrajectoryMessage = {
  readonly role: string;
  readonly content: string;
  readonly reasoning?: string;
  readonly name?: string;
  readonly toolCallId?: string;
  readonly toolCalls?: readonly {
    readonly id: string;
    readonly name: string;
    readonly arguments: unknown;
  }[];
  readonly isError?: boolean;
};

const text = (value: unknown): string => typeof value === "string" ? value : "";

function summarize(event: ToolLifecycleEvent): string {
  if (event.type === "tool_result" || event.type === "tool_start") {
    const input = event.input;
    if (input && typeof input === "object") {
      const record = input as Record<string, unknown>;
      for (const key of ["path", "file_path", "command", "query", "url", "description"]) {
        if (typeof record[key] === "string") return text(record[key]).split("\n", 1)[0] ?? "";
      }
    }
    return text(event.tool);
  }
  const value = text(event.text ?? (event.error as { message?: string } | undefined)?.message);
  return value.replace(/\s+/g, " ").trim().slice(0, 120);
}

function describe(event: ToolLifecycleEvent): Pick<TrajectoryRow, "lane" | "label" | "status"> {
  switch (event.type) {
    case "user_message":
      return { lane: "input", label: "用户输入", status: "info" };
    case "assistant_reasoning_stream":
      return { lane: "model", label: "思考", status: event.streaming ? "running" : "complete" };
    case "assistant_stream":
      return { lane: "model", label: "模型输出", status: "complete" };
    case "tool_start":
      return { lane: "tool", label: text(event.tool) || "工具", status: "running" };
    case "tool_result":
      return {
        lane: "tool",
        label: text(event.tool) || "工具",
        status: event.isError === true ? "failed" : "complete",
      };
    case "error":
      return { lane: "runtime", label: "运行错误", status: "failed" };
    case "done":
      return { lane: "runtime", label: "本轮完成", status: "complete" };
    case "model_fallback":
      return { lane: "runtime", label: "模型切换", status: "info" };
    default:
      return { lane: "runtime", label: text(event.type) || "运行事件", status: "info" };
  }
}

export function buildTrajectoryRows(events: readonly ToolLifecycleEvent[]): TrajectoryRow[] {
  return mergeToolLifecycleEvents(events).map((event, index) => {
    const details = describe(event);
    const startedAt = typeof event.startedAt === "number" ? event.startedAt : undefined;
    const finishedAt = typeof event.finishedAt === "number" ? event.finishedAt : undefined;
    return {
      key: typeof event.callId === "string" ? event.callId : `${event.type}-${index}`,
      ...details,
      summary: summarize(event),
      event,
      ...(startedAt !== undefined && finishedAt !== undefined
        ? { durationMs: Math.max(0, finishedAt - startedAt) }
        : {}),
    };
  });
}

export function buildPersistedTrajectoryRows(
  messages: readonly TrajectoryMessage[],
): TrajectoryRow[] {
  const events: ToolLifecycleEvent[] = [];
  const calls = new Map<string, { name: string; input: unknown }>();

  for (const message of messages) {
    if (message.role === "user") {
      events.push({ type: "user_message", text: message.content });
      continue;
    }

    if (message.role === "assistant") {
      if (message.reasoning) {
        events.push({
          type: "assistant_reasoning_stream",
          text: message.reasoning,
          streaming: false,
        });
      }
      if (message.content) events.push({ type: "assistant_stream", text: message.content });
      for (const call of message.toolCalls ?? []) {
        calls.set(call.id, { name: call.name, input: call.arguments });
        events.push({
          type: "tool_start",
          callId: call.id,
          tool: call.name,
          input: call.arguments,
        });
      }
      continue;
    }

    if (message.role === "tool" && message.toolCallId) {
      const call = calls.get(message.toolCallId);
      events.push({
        type: "tool_result",
        callId: message.toolCallId,
        tool: message.name ?? call?.name,
        input: call?.input,
        result: message.content,
        isError: message.isError,
      });
    }
  }

  return buildTrajectoryRows(events).map((row, index) => ({
    ...row,
    key: `history-${index}-${row.key}`,
  }));
}
