export interface StreamingMarkdownParts {
  readonly stable: string;
  readonly tail: string;
  readonly openFence?: {
    readonly lang?: string;
    readonly body: string;
  };
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const LIST_MARKER = /^([-*+]|\d+[.)])(\s|$)/;

function languageFromInfo(info: string): string | undefined {
  const first = info.trim().split(/\s+/)[0] ?? "";
  return /^[\w-]+$/.test(first) ? first : undefined;
}

function isSafeTopLevel(line: string): boolean {
  if (!line || /^\s/.test(line)) return false;
  if (/^[>|<]/.test(line)) return false;
  if (LIST_MARKER.test(line)) return false;
  return true;
}

/** Keep complete Markdown blocks stable while the final block is still growing. */
export function splitStreamingMarkdown(text: string): StreamingMarkdownParts {
  if (!text) return { stable: "", tail: "" };

  const lines = text.split("\n");
  let offset = 0;
  let fence: { readonly char: string; readonly length: number } | null = null;
  let openFence: {
    readonly lang?: string;
    readonly bodyStart: number;
    readonly start: number;
  } | null = null;
  let lastBoundary = 0;
  let pendingBlank: number | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const lineEnd = offset + raw.length + (index < lines.length - 1 ? 1 : 0);
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;

    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) {
        fence = null;
        openFence = null;
        lastBoundary = lineEnd;
        pendingBlank = null;
      }
      offset = lineEnd;
      continue;
    }

    const open = FENCE_OPEN.exec(line);
    if (open) {
      if (pendingBlank !== null) {
        lastBoundary = pendingBlank;
        pendingBlank = null;
      }
      const lang = languageFromInfo(open[2] ?? "");
      fence = { char: open[1]![0]!, length: open[1]!.length };
      openFence = {
        ...(lang ? { lang } : {}),
        bodyStart: lineEnd,
        start: offset,
      };
    } else if (!line.trim()) {
      pendingBlank = lineEnd;
    } else if (pendingBlank !== null) {
      if (isSafeTopLevel(line)) lastBoundary = pendingBlank;
      pendingBlank = null;
    }
    offset = lineEnd;
  }

  if (openFence) {
    return {
      stable: text.slice(0, openFence.start),
      tail: "",
      openFence: {
        ...(openFence.lang ? { lang: openFence.lang } : {}),
        body: text.slice(openFence.bodyStart),
      },
    };
  }

  if (pendingBlank !== null) lastBoundary = pendingBlank;
  return {
    stable: text.slice(0, lastBoundary),
    tail: text.slice(lastBoundary),
  };
}

/** Split only at paragraph boundaries that cannot split a list, quote, or table. */
export function splitMarkdownBlocks(text: string): string[] {
  if (!text) return [];
  if (/^ {0,3}\[[^\]^][^\]]*\]:[ \t]/m.test(text)
    || /^ {0,3}\[\^[^\]]+\]:[ \t]/m.test(text)) {
    return [text];
  }

  const lines = text.split("\n");
  const blocks: string[] = [];
  let offset = 0;
  let blockStart = 0;
  let pendingBlank: number | null = null;
  let fence: { readonly char: string; readonly length: number } | null = null;

  const addBlock = (end: number) => {
    const block = text.slice(blockStart, end);
    if (block.trim()) blocks.push(block);
    blockStart = end;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const lineEnd = offset + raw.length + (index < lines.length - 1 ? 1 : 0);
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;

    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) {
        fence = null;
        addBlock(lineEnd);
        pendingBlank = null;
      }
      offset = lineEnd;
      continue;
    }

    const open = FENCE_OPEN.exec(line);
    if (open) {
      if (pendingBlank !== null && isSafeTopLevel(line)) addBlock(pendingBlank);
      pendingBlank = null;
      fence = { char: open[1]![0]!, length: open[1]!.length };
    } else if (!line.trim()) {
      pendingBlank = lineEnd;
    } else if (pendingBlank !== null) {
      if (isSafeTopLevel(line)) addBlock(pendingBlank);
      pendingBlank = null;
    }
    offset = lineEnd;
  }

  addBlock(text.length);
  return blocks;
}
