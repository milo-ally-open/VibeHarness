import type { ConversationMessage } from "@vibeharness/sdk";

const MESSAGE_OVERHEAD_TOKENS = 4;
const TEXT_CHARS_PER_TOKEN = 4;
const JSON_CHARS_PER_TOKEN = 3;
const IMAGE_ESTIMATE_TOKENS = 1_700;
const MIN_OUTPUT_TOKENS = 256;
const CONTEXT_SAFETY_TOKENS = 1_024;

export interface OutputTokenBudget {
  readonly tokens: number;
  readonly available: number;
  readonly overflow: boolean;
}

/** Bound a declared model output limit to the estimated space left in its context window. */
export function resolveOutputTokenBudget(input: {
  readonly configuredMaxOutputTokens?: number;
  readonly contextWindow?: number;
  readonly inputTokens: number;
}): OutputTokenBudget | undefined {
  const configured = input.configuredMaxOutputTokens;
  if (configured === undefined || !Number.isSafeInteger(configured) || configured <= 0) {
    return undefined;
  }

  const contextWindow = input.contextWindow;
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return { tokens: Math.floor(configured), available: Number.POSITIVE_INFINITY, overflow: false };
  }

  const estimatedInput = Number.isFinite(input.inputTokens)
    ? Math.max(0, Math.floor(input.inputTokens))
    : 0;
  const available = contextWindow - estimatedInput - CONTEXT_SAFETY_TOKENS;
  const minimum = Math.min(MIN_OUTPUT_TOKENS, Math.floor(configured));
  if (available < minimum) {
    return { tokens: minimum, available, overflow: true };
  }

  return {
    tokens: Math.min(Math.floor(configured), available),
    available,
    overflow: false,
  };
}

export class PromptTooLargeError extends Error {
  constructor(
    readonly inputTokens: number,
    readonly outputTokens: number,
    readonly contextWindow: number,
  ) {
    super(
      `The estimated prompt (${inputTokens.toLocaleString()} tokens) leaves too little room for the model response in a ${contextWindow.toLocaleString()} token context window. Reduce the current request or its attachments.`,
    );
    this.name = "PromptTooLargeError";
  }
}

export function estimateTextTokens(
  text: string,
  charsPerToken = TEXT_CHARS_PER_TOKEN,
): number {
  if (!text) return 0;
  let cjkCharacters = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code >= 0x1100 && code <= 0x11ff)
      || (code >= 0x3000 && code <= 0x30ff)
      || (code >= 0x3400 && code <= 0x4dbf)
      || (code >= 0x4e00 && code <= 0x9fff)
      || (code >= 0xac00 && code <= 0xd7af)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xff00 && code <= 0xffef)) {
      cjkCharacters += 1;
    }
  }
  return cjkCharacters
    + Math.ceil((text.length - cjkCharacters) / charsPerToken);
}

export function estimateJsonTokens(value: unknown): number {
  if (value === null || value === undefined) return 0;
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    return serialized ? estimateTextTokens(serialized, JSON_CHARS_PER_TOKEN) : 0;
  } catch {
    return 0;
  }
}

function estimateMessageMetadataTokens(
  metadata: Readonly<Record<string, unknown>>,
): number {
  const entries = Object.entries(metadata)
    .filter(([key]) => !key.startsWith("vibeharness"));
  return entries.length === 0 ? 0 : estimateJsonTokens(Object.fromEntries(entries));
}

export function estimateConversationTokens(
  messages: readonly ConversationMessage[],
): number {
  return messages.reduce((total, message) => {
    let messageTokens = MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(message.content);
    if (message.name) messageTokens += estimateTextTokens(message.name);
    if (message.toolCallId) messageTokens += estimateTextTokens(message.toolCallId);
    if (message.toolCalls) {
      for (const call of message.toolCalls) {
        messageTokens += estimateTextTokens(call.name);
        messageTokens += estimateJsonTokens(call.arguments);
      }
    }
    if (message.metadata) messageTokens += estimateMessageMetadataTokens(message.metadata);
    messageTokens += (message.images?.length ?? 0) * IMAGE_ESTIMATE_TOKENS;
    return total + messageTokens;
  }, 0);
}

function excerpt(text: string, maxCharacters: number): string {
  if (text.length <= maxCharacters) return text;
  const head = Math.floor(maxCharacters * 0.55);
  const tail = Math.floor(maxCharacters * 0.35);
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n... [${omitted} chars trimmed] ...\n${text.slice(-tail)}`;
}

export function fitTextToTokenBudget(text: string, budgetTokens: number): string {
  if (estimateTextTokens(text) <= budgetTokens) return text;
  if (budgetTokens <= 0) return "";

  const notice = "[Earlier context omitted to fit the summary input budget.]";
  const prefix = `${notice}\n`;
  if (estimateTextTokens(prefix) >= budgetTokens) {
    return notice.slice(0, budgetTokens);
  }

  let low = 0;
  let high = text.length;
  let best = prefix;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = `${prefix}${excerpt(text, middle)}`;
    if (estimateTextTokens(candidate) <= budgetTokens) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}
