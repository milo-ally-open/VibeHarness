export interface SessionSearchRowSnippet {
  readonly text: string;
  readonly ranges: readonly { readonly start: number; readonly end: number }[];
  readonly messageIndex: number;
  readonly role: "user" | "assistant";
  readonly prefix: boolean;
  readonly suffix: boolean;
}

export interface SessionSearchRowHit {
  readonly sessionId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly snippets: readonly SessionSearchRowSnippet[];
}

export interface SessionSearchRow {
  readonly key: string;
  readonly hit: SessionSearchRowHit;
  readonly snippet: SessionSearchRowSnippet | null;
}

export function flattenSessionSearchRows(
  hits: readonly SessionSearchRowHit[],
): SessionSearchRow[] {
  const rows: SessionSearchRow[] = [];
  for (const hit of hits) {
    rows.push({ key: `${hit.sessionId}:header`, hit, snippet: null });
    const snippets = hit.snippets
      .map((snippet, index) => ({ snippet, index }))
      .sort((left, right) => left.snippet.messageIndex - right.snippet.messageIndex
        || left.index - right.index);
    for (const { snippet, index } of snippets) {
      rows.push({ key: `${hit.sessionId}:snippet-${index}`, hit, snippet });
    }
  }
  return rows;
}
