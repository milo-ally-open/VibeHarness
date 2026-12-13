const MAX_DIFF_CELLS = 1_000_000;

export interface TextChangeStats {
  readonly added: number;
  readonly removed: number;
}

/** Count changed lines with bounded memory and time for one tool execution. */
export function countTextChangeStats(
  before: string | null,
  after: string | null,
): TextChangeStats | undefined {
  if (before === after) return { added: 0, removed: 0 };
  const beforeLines = lines(before ?? "");
  const afterLines = lines(after ?? "");
  if (beforeLines.length * afterLines.length > MAX_DIFF_CELLS) return undefined;

  const lcs = new Uint32Array(afterLines.length + 1);
  for (const beforeLine of beforeLines) {
    let diagonal = 0;
    for (let column = 1; column <= afterLines.length; column += 1) {
      const previous = lcs[column]!;
      lcs[column] = beforeLine === afterLines[column - 1]
        ? diagonal + 1
        : Math.max(previous, lcs[column - 1]!);
      diagonal = previous;
    }
  }

  const unchanged = lcs[afterLines.length]!;
  return {
    added: afterLines.length - unchanged,
    removed: beforeLines.length - unchanged,
  };
}

function lines(value: string): string[] {
  if (!value) return [];
  const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const result = normalized.split("\n");
  if (result.at(-1) === "") result.pop();
  return result;
}
