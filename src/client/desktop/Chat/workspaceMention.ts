export type WorkspaceMention = {
  readonly name: string;
  readonly path: string;
  readonly type: "directory" | "file";
  readonly folderId: string;
  readonly alias: string;
  readonly displayPath: string;
};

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
