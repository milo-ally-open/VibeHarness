export type ToolRejectionKind = "invalid_arguments" | "unavailable";

export interface ToolRejectionInput {
  readonly tool: string;
  readonly kind: ToolRejectionKind;
  readonly reason: string;
  readonly rawArguments?: string;
  readonly availableTools?: readonly string[];
  readonly maxTools?: number;
}

const RAW_ARGUMENT_LIMIT = 240;
const DEFAULT_MAX_TOOLS = 20;

function clipArguments(raw: string): string {
  const flattened = raw.replace(/\s+/g, " ").trim();
  if (flattened.length <= RAW_ARGUMENT_LIMIT) return flattened;
  return `${flattened.slice(0, RAW_ARGUMENT_LIMIT)}…`;
}

function formatAvailableTools(
  tools: readonly string[],
  maxTools: number,
): string {
  const visible = tools.slice(0, maxTools);
  const suffix = tools.length > visible.length ? ", …" : "";
  return `${visible.join(", ")}${suffix}`;
}

export function formatToolRejection(input: ToolRejectionInput): string {
  const lines = [
    `Tool call rejected (${input.kind}).`,
    `Tool: ${input.tool}`,
    `Reason: ${input.reason}`,
  ];

  if (input.rawArguments?.trim()) {
    lines.push(`Arguments received: ${clipArguments(input.rawArguments)}`);
  }

  if (input.kind === "invalid_arguments") {
    lines.push(
      `Fix: send one JSON object matching the input schema and call ${input.tool} again.`,
    );
  } else {
    lines.push("Fix: choose an available tool below. Do not retry this unavailable name.");
  }

  if (input.availableTools?.length) {
    lines.push(`Available now: ${formatAvailableTools(
      input.availableTools,
      input.maxTools ?? DEFAULT_MAX_TOOLS,
    )}`);
  }

  return lines.join("\n");
}

export function serializeToolArguments(argumentsValue: unknown): string | undefined {
  if (typeof argumentsValue === "string") return argumentsValue;
  try {
    const serialized = JSON.stringify(argumentsValue);
    return serialized === undefined ? undefined : serialized;
  } catch {
    return undefined;
  }
}
