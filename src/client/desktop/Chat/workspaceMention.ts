export type WorkspaceMention = {
  readonly name: string;
  readonly path: string;
  readonly type: "directory" | "file";
  readonly folderId: string;
  readonly alias: string;
  readonly displayPath: string;
};

/** Quote paths containing characters that terminate a bare @ reference. */
export function needsQuotedMention(path: string): boolean {
  return /[\s@"'(),，。；：、！？（）\[\]{}<>]/u.test(path);
}

/** Encode a workspace path for a quoted @ reference. */
export function escapeQuotedMentionPath(path: string): string {
  return path.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
}

/** Keep an @ inside an unfinished quoted path from starting a new query. */
export function findMentionStart(value: string, caret: number): number {
  if (caret <= 0) return -1;
  let quoted = -1;
  for (let index = 0; index < caret; index += 1) {
    if (quoted < 0 && value[index] === "@" && value[index + 1] === '"') {
      quoted = index;
      index += 1;
      continue;
    }
    if (quoted < 0) continue;
    if (value[index] === "\\") {
      index += 1;
      continue;
    }
    if (value[index] === '"') quoted = -1;
  }
  if (quoted >= 0) return quoted;
  return value.lastIndexOf("@", caret - 1);
}

/** Highlight matching characters in order, including matches across directory names. */
export function mentionHighlight(text: string, query: string): Array<{ text: string; matched: boolean }> {
  const needle = query.toLocaleLowerCase().replace(/\s/g, "");
  const lower = text.toLocaleLowerCase();
  const parts: Array<{ text: string; matched: boolean }> = [];
  let position = 0;
  for (let index = 0; index < text.length; index += 1) {
    const matched = position < needle.length && lower[index] === needle[position];
    if (matched) position += 1;
    const last = parts.at(-1);
    if (last?.matched === matched) last.text += text[index];
    else parts.push({ text: text[index]!, matched });
  }
  return parts;
}

export type ComposerTextPart = { readonly text: string; readonly reference?: string };

/** Split only references selected from the workspace picker. */
export function splitComposerMentions(text: string, references: readonly string[]): ComposerTextPart[] {
  const parts: ComposerTextPart[] = [];
  const candidates = [...references].filter(Boolean).sort((a, b) => b.length - a.length);
  let cursor = 0;
  while (cursor < text.length) {
    let start = -1;
    let reference: string | undefined;
    for (const candidate of candidates) {
      let index = text.indexOf(candidate, cursor);
      while (index >= 0 && ((index > 0 && !/[\s(（,，;；、。]/.test(text[index - 1]!))
        || (index + candidate.length < text.length && !/[\s),，。；;!?！？]/.test(text[index + candidate.length]!)))) {
        index = text.indexOf(candidate, index + 1);
      }
      if (index >= 0 && (start < 0 || index < start)) {
        start = index;
        reference = candidate;
      }
    }
    if (start < 0 || !reference) break;
    if (start > cursor) parts.push({ text: text.slice(cursor, start) });
    parts.push({ text: reference, reference });
    cursor = start + reference.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

/** Delete a selected reference as one unit when the caret is at its edge. */
export function deleteComposerMention(
  text: string, references: readonly string[], caret: number, key: "Backspace" | "Delete",
): { text: string; caret: number } | undefined {
  let offset = 0;
  for (const part of splitComposerMentions(text, references)) {
    const end = offset + part.text.length;
    if (part.reference && ((key === "Backspace" && (caret === end || (caret === end + 1 && text[end] === " ")))
      || (key === "Delete" && caret === offset))) {
      const after = end + (text[end] === " " ? 1 : 0);
      return { text: text.slice(0, offset) + text.slice(after), caret: offset };
    }
    offset = end;
  }
  return undefined;
}
