export type TextEditLevel =
  | "exact"
  | "line-ending"
  | "line-number-prefix"
  | "trailing-whitespace"
  | "indentation"
  | "unicode";

export type TextEditOutcome =
  | {
      readonly ok: true;
      readonly content: string;
      readonly count: number;
      readonly level: TextEditLevel;
    }
  | {
      readonly ok: false;
      readonly reason: "not-found" | "not-unique";
      readonly positions: readonly number[];
    };

interface SourceLine {
  readonly text: string;
  readonly start: number;
  readonly textEnd: number;
  readonly lineEnd: number;
}

interface LocatedEdit {
  readonly start: number;
  readonly end: number;
  readonly lineEnding: "\n" | "\r\n";
}

function splitLines(content: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  while (start < content.length) {
    const newline = content.indexOf("\n", start);
    if (newline < 0) {
      const textEnd = content.endsWith("\r") ? content.length - 1 : content.length;
      lines.push({ text: content.slice(start, textEnd), start, textEnd, lineEnd: content.length });
      break;
    }
    const textEnd = newline > start && content[newline - 1] === "\r" ? newline - 1 : newline;
    lines.push({ text: content.slice(start, textEnd), start, textEnd, lineEnd: newline + 1 });
    start = newline + 1;
  }
  return lines;
}

function lineEndingAt(content: string, offset: number): "\n" | "\r\n" {
  const newline = content.indexOf("\n", offset);
  return newline > 0 && content[newline - 1] === "\r" ? "\r\n" : "\n";
}

function normalizeLine(level: TextEditLevel, text: string): string {
  if (level === "line-number-prefix") return text.replace(/^\s*\d+:\s?/, "");
  if (level === "trailing-whitespace") return text.replace(/[\t ]+$/, "");
  if (level === "indentation") return text.trim();
  if (level === "unicode") return normalizeUnicode(text).trim();
  return text;
}

function normalizeUnicode(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2015]/g, "-")
    .replace(/\u00A0/g, " ");
}

function unicodePattern(text: string): RegExp {
  const parts = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("");
  let pattern = "";
  for (let index = 0; index < parts.length; index += 1) {
    const character = parts[index]!;
    if (character === "." && parts[index + 1] === "." && parts[index + 2] === ".") {
      pattern += "(?:\\.{3}|\\u2026)";
      index += 2;
      continue;
    }
    if (character === "\u2026") {
      pattern += "(?:\\u2026|\\.{3})";
      continue;
    }
    if (character === "\n") {
      pattern += "\\r?\\n";
      continue;
    }
    if ("'\u2018\u2019\u201A\u201B\u2032".includes(character)) {
      pattern += "['\\u2018\\u2019\\u201A\\u201B\\u2032]";
      continue;
    }
    if ('"\u201C\u201D\u201E\u201F\u2033'.includes(character)) {
      pattern += '["\\u201C\\u201D\\u201E\\u201F\\u2033]';
      continue;
    }
    if ("-\u2013\u2014\u2015".includes(character)) {
      pattern += "[-\\u2013\\u2014\\u2015]";
      continue;
    }
    if (character === " " || character === "\u00A0") {
      pattern += "[ \\u00A0]";
      continue;
    }
    pattern += character.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
  }
  return new RegExp(pattern, "g");
}

function unicodeMatches(content: string, needle: string): LocatedEdit[] {
  const pattern = unicodePattern(needle);
  const matches: LocatedEdit[] = [];
  for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
    matches.push({
      start: match.index,
      end: match.index + match[0].length,
      lineEnding: lineEndingAt(content, match.index),
    });
    if (matches.length >= 2) break;
  }
  return matches;
}

function locateLines(
  content: string,
  oldText: string,
  level: Exclude<TextEditLevel, "exact" | "line-ending">,
  trailingNewline: boolean,
): LocatedEdit[] {
  const sourceLines = splitLines(content);
  const wantedLines = oldText.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    .replace(/\n$/, "").split("\n");
  if (!wantedLines.length || wantedLines.length > sourceLines.length) return [];
  const wanted = wantedLines.map((line) => normalizeLine(level, line));
  const matches: LocatedEdit[] = [];
  for (let start = 0; start + wanted.length <= sourceLines.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < wanted.length; offset += 1) {
      if (normalizeLine(level, sourceLines[start + offset]!.text) !== wanted[offset]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    const first = sourceLines[start]!;
    const last = sourceLines[start + wanted.length - 1]!;
    matches.push({
      start: first.start,
      end: trailingNewline ? last.lineEnd : last.textEnd,
      lineEnding: lineEndingAt(content, first.start),
    });
  }
  return matches;
}

function locate(content: string, oldText: string): {
  readonly matches: LocatedEdit[];
  readonly level: TextEditLevel;
} {
  if (!oldText) return { matches: [], level: "exact" };
  const exact = literalMatches(content, oldText, 2);
  if (exact.length) return { matches: exact, level: "exact" };

  const normalizedNeedle = oldText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalizedNeedle.includes("\n")) {
    const candidates: Array<{
      readonly level: Exclude<TextEditLevel, "exact" | "line-ending">;
      readonly text: string;
    }> = [
      {
        level: "line-number-prefix",
        text: normalizedNeedle.replace(/^\s*\d+:\s?/, ""),
      },
      {
        level: "trailing-whitespace",
        text: normalizedNeedle.replace(/[\t ]+$/, ""),
      },
      { level: "indentation", text: normalizedNeedle.trim() },
    ];
    for (const candidate of candidates) {
      if (!candidate.text || candidate.text === normalizedNeedle) continue;
      const matches = literalMatches(content, candidate.text);
      if (matches.length) return { matches: matches.slice(0, 2), level: candidate.level };
    }
  }

  if (normalizedNeedle.includes("\n")) {
    const escaped = normalizedNeedle.split("\n").map((part) =>
      part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\r?\\n");
    const pattern = new RegExp(escaped, "g");
    const matches: LocatedEdit[] = [];
    for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
      matches.push({
        start: match.index,
        end: match.index + match[0].length,
        lineEnding: lineEndingAt(content, match.index),
      });
      if (matches.length >= 2) break;
    }
    if (matches.length) return { matches, level: "line-ending" };
  }

  const unicode = unicodeMatches(content, normalizedNeedle);
  if (unicode.length) return { matches: unicode, level: "unicode" };

  const trailingNewline = normalizedNeedle.endsWith("\n");
  for (const level of ["line-number-prefix", "trailing-whitespace", "indentation"] as const) {
    const matches = locateLines(content, normalizedNeedle, level, trailingNewline);
    if (matches.length) return { matches: matches.slice(0, 2), level };
  }
  return { matches: [], level: "exact" };
}

function literalMatches(
  content: string,
  needle: string,
  limit = Number.MAX_SAFE_INTEGER,
): LocatedEdit[] {
  const matches: LocatedEdit[] = [];
  for (
    let index = content.indexOf(needle);
    index >= 0;
    index = content.indexOf(needle, index + needle.length)
  ) {
    matches.push({
      start: index,
      end: index + needle.length,
      lineEnding: lineEndingAt(content, index),
    });
    if (matches.length >= limit) break;
  }
  return matches;
}

function withLineEnding(content: string, ending: "\n" | "\r\n"): string {
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return ending === "\r\n" ? normalized.replace(/\n/g, "\r\n") : normalized;
}

export function applyTextEdit(
  content: string,
  oldText: string,
  newText: string,
  options: { readonly replaceAll?: boolean } = {},
): TextEditOutcome {
  const located = locate(content, oldText);
  if (located.matches.length === 0) {
    return { ok: false, reason: "not-found", positions: [] };
  }
  if (!options.replaceAll && located.matches.length > 1) {
    return {
      ok: false,
      reason: "not-unique",
      positions: located.matches.map((match) => match.start),
    };
  }

  const matches = options.replaceAll
    ? locateAll(content, oldText, located.level)
    : located.matches.slice(0, 1);
  let updated = content;
  for (const match of [...matches].reverse()) {
    updated = updated.slice(0, match.start)
      + withLineEnding(newText, match.lineEnding)
      + updated.slice(match.end);
  }
  return {
    ok: true,
    content: updated,
    count: matches.length,
    level: located.level,
  };
}

function locateAll(
  content: string,
  oldText: string,
  level: TextEditLevel,
): LocatedEdit[] {
  if (level === "exact") return literalMatches(content, oldText);
  if (level === "line-ending") {
    const normalized = oldText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const escaped = normalized.split("\n").map((part) =>
      part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\r?\\n");
    const pattern = new RegExp(escaped, "g");
    const matches: LocatedEdit[] = [];
    for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
      matches.push({
        start: match.index,
        end: match.index + match[0].length,
        lineEnding: lineEndingAt(content, match.index),
      });
    }
    return matches;
  }
  if (level === "unicode") {
    const pattern = unicodePattern(oldText);
    const matches: LocatedEdit[] = [];
    for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
      matches.push({
        start: match.index,
        end: match.index + match[0].length,
        lineEnding: lineEndingAt(content, match.index),
      });
    }
    return matches;
  }
  return locateLines(
    content,
    oldText,
    level,
    oldText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").endsWith("\n"),
  );
}

export function lineOfOffset(content: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < Math.min(Math.max(offset, 0), content.length); index += 1) {
    if (content.charCodeAt(index) === 10) line += 1;
  }
  return line;
}
