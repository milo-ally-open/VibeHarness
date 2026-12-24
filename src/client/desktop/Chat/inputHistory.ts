export interface InputHistoryMessage {
  readonly role: string;
  readonly content: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface InputHistoryState {
  readonly index: number;
  readonly savedDraft: string;
}

export const INITIAL_INPUT_HISTORY_STATE: InputHistoryState = {
  index: -1,
  savedDraft: "",
};

const MAX_INPUT_HISTORY_ENTRIES = 100;

export function isCaretOnFirstLine(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): boolean {
  if (selectionStart !== selectionEnd) return false;
  if (selectionStart <= 0) return true;
  return value.lastIndexOf("\n", selectionStart - 1) === -1;
}

export function isCaretOnLastLine(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): boolean {
  if (selectionStart !== selectionEnd) return false;
  if (selectionEnd >= value.length) return true;
  return value.indexOf("\n", selectionEnd) === -1;
}

export function appendInputHistory(
  history: readonly string[],
  entry: string,
  maxEntries: number = MAX_INPUT_HISTORY_ENTRIES,
): string[] {
  const trimmed = entry.trim();
  if (!trimmed) return [...history];
  const next = history[history.length - 1] === trimmed
    ? [...history]
    : [...history, trimmed];
  return next.length > maxEntries
    ? next.slice(next.length - maxEntries)
    : next;
}

export function collectUserInputHistory(
  messages: readonly InputHistoryMessage[],
  extra: readonly string[] = [],
  maxEntries: number = MAX_INPUT_HISTORY_ENTRIES,
): string[] {
  let result: string[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    if (message.metadata?.hidden === true) continue;
    result = appendInputHistory(result, message.content, maxEntries);
  }
  for (const item of extra) {
    result = appendInputHistory(result, item, maxEntries);
  }
  return result;
}

export function stepInputHistory(input: {
  readonly direction: "up" | "down";
  readonly history: readonly string[];
  readonly state: InputHistoryState;
  readonly draft: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}): {
  readonly handled: boolean;
  readonly nextText: string;
  readonly nextState: InputHistoryState;
  readonly nextCaret: number;
} {
  const { direction, history, state, draft, selectionStart, selectionEnd } = input;
  if (history.length === 0) {
    return {
      handled: false,
      nextText: draft,
      nextState: state,
      nextCaret: selectionStart,
    };
  }

  if (direction === "up") {
    if (!isCaretOnFirstLine(draft, selectionStart, selectionEnd)) {
      return {
        handled: false,
        nextText: draft,
        nextState: state,
        nextCaret: selectionStart,
      };
    }
    if (state.index === -1) {
      const nextIndex = history.length - 1;
      const nextText = history[nextIndex]!;
      return {
        handled: true,
        nextText,
        nextState: { index: nextIndex, savedDraft: draft },
        nextCaret: nextText.length,
      };
    }
    if (state.index > 0) {
      const nextIndex = state.index - 1;
      const nextText = history[nextIndex]!;
      return {
        handled: true,
        nextText,
        nextState: { index: nextIndex, savedDraft: state.savedDraft },
        nextCaret: nextText.length,
      };
    }
    return {
      handled: true,
      nextText: draft,
      nextState: state,
      nextCaret: selectionStart,
    };
  }

  if (state.index < 0 || !isCaretOnLastLine(draft, selectionStart, selectionEnd)) {
    return {
      handled: false,
      nextText: draft,
      nextState: state,
      nextCaret: selectionStart,
    };
  }

  if (state.index < history.length - 1) {
    const nextIndex = state.index + 1;
    const nextText = history[nextIndex]!;
    return {
      handled: true,
      nextText,
      nextState: { index: nextIndex, savedDraft: state.savedDraft },
      nextCaret: nextText.length,
    };
  }

  const restored = state.savedDraft;
  return {
    handled: true,
    nextText: restored,
    nextState: INITIAL_INPUT_HISTORY_STATE,
    nextCaret: restored.length,
  };
}
