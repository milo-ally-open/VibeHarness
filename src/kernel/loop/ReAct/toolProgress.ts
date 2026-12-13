export interface PartialToolCall {
  readonly name: string;
  readonly arguments: string;
}

export interface ToolCallProgress {
  readonly count: number;
  readonly tool?: string;
  readonly names?: readonly string[];
  readonly path?: string;
  readonly chars: number;
}

function readPartialPath(argumentsText: string): string | undefined {
  const match = /"(?:path|file_path)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(argumentsText);
  if (!match) return undefined;

  try {
    const value: unknown = JSON.parse(`"${match[1]}"`);
    return typeof value === "string" && value.trim() ? value : undefined;
  } catch {
    return undefined;
  }
}

export function summarizeToolCalls(calls: readonly PartialToolCall[]): ToolCallProgress {
  const names = calls.map((call) => call.name).filter(Boolean);
  const path = calls
    .map((call) => readPartialPath(call.arguments))
    .find((value) => value !== undefined);
  const tool = names.at(-1);

  return {
    count: calls.length,
    ...(tool ? { tool } : {}),
    ...(names.length ? { names } : {}),
    ...(path ? { path } : {}),
    chars: calls.reduce((total, call) => total + call.arguments.length, 0),
  };
}

export function createToolProgressSampler(
  minChars = 512,
): (calls: readonly PartialToolCall[]) => ToolCallProgress | null {
  let lastKey = "";
  let lastChars = 0;

  return (calls) => {
    const progress = summarizeToolCalls(calls);
    const key = `${progress.count}|${(progress.names ?? []).join(",")}|${progress.path ?? ""}`;
    if (lastKey && key === lastKey && progress.chars - lastChars < minChars) return null;

    lastKey = key;
    lastChars = progress.chars;
    return progress;
  };
}
