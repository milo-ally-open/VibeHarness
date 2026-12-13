export interface SourceLine {
  readonly number: number;
  readonly text: string;
  readonly truncated?: boolean;
}

export interface LineSliceOptions {
  readonly budgetTokens: number;
  readonly startLine: number;
  readonly totalLines: number;
  readonly maxLines?: number;
  readonly maxCharacters?: number;
  readonly cost?: (text: string) => number;
}

export interface LineSlice {
  readonly text: string;
  readonly shownLines: number;
  readonly lastLine: number;
  readonly lineTruncated: boolean;
}

const DEFAULT_MAX_LINES = 400;
const CONTINUATION_RESERVE_TOKENS = 64;
const LINE_TRUNCATED_NOTE = "... [a line exceeded the output limit; use search to inspect the full line]";

export function sliceLinesForModel(
  sourceLines: readonly SourceLine[],
  options: LineSliceOptions,
): LineSlice {
  const cost = options.cost ?? ((text: string) => text.length);
  const startLine = Math.max(1, options.startLine);
  const maxLines = Math.max(1, options.maxLines ?? DEFAULT_MAX_LINES);
  const lines: string[] = [];
  let usedTokens = 0;
  let usedCharacters = 0;
  let lastLine = startLine - 1;
  let lineTruncated = false;

  for (const source of sourceLines) {
    if (source.number < startLine || lines.length >= maxLines) continue;
    const prefix = `${source.number}: `;
    const characterBudget = options.maxCharacters === undefined
      ? Number.POSITIVE_INFINITY
      : options.maxCharacters - usedCharacters - prefix.length - 1;
    const reserve = source.number < options.totalLines
      ? CONTINUATION_RESERVE_TOKENS
      : 0;
    const availableTokens = Math.max(0, options.budgetTokens - usedTokens - reserve - 1);
    const availableCharacters = Math.max(0, characterBudget);
    const whole = `${prefix}${source.text}`;
    const wholeCost = cost(whole);
    const exceedsBudget = source.truncated === true
      || source.text.length > availableCharacters
      || wholeCost > availableTokens;

    if (!exceedsBudget) {
      lines.push(whole);
      usedTokens += wholeCost + 1;
      usedCharacters += whole.length + 1;
      lastLine = source.number;
      continue;
    }

    const marker = " ... [line truncated]";
    let low = 0;
    let high = Math.min(source.text.length, availableCharacters);
    let best = "";
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const candidate = `${prefix}${source.text.slice(0, middle)}${marker}`;
      if (cost(candidate) <= availableTokens
        && candidate.length <= prefix.length + availableCharacters) {
        best = candidate;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (!best && lines.length > 0) break;
    if (!best) {
      const fallback = `${prefix}${marker}`;
      if (cost(fallback) > options.budgetTokens
        || (options.maxCharacters !== undefined && fallback.length > options.maxCharacters)) {
        break;
      }
      best = fallback;
    }
    lines.push(best);
    usedTokens += cost(best) + 1;
    usedCharacters += best.length + 1;
    lastLine = source.number;
    lineTruncated = true;
    break;
  }

  const notes: string[] = [];
  if (lastLine < options.totalLines) {
    notes.push(
      `... [${options.totalLines - lastLine} more lines of ${options.totalLines}; use offset=${lastLine + 1}]`,
    );
  } else if (lastLine >= startLine) {
    const unit = options.totalLines === 1 ? "line" : "lines";
    notes.push(`... [end of file; ${options.totalLines} ${unit} total]`);
  } else if (startLine > options.totalLines) {
    notes.push(`... [file has ${options.totalLines} lines; requested offset=${startLine} is past the end]`);
  }

  if (lineTruncated) {
    notes.push(LINE_TRUNCATED_NOTE);
    notes.push("... [use grep to locate the remaining content of this line]");
  }
  return {
    text: [lines.join("\n"), ...notes].filter(Boolean).join("\n"),
    shownLines: lines.length,
    lastLine,
    lineTruncated,
  };
}
