export const DEFAULT_CONTEXT_WINDOW_TOKENS = 96_000;

type ModelContextUsage = { readonly usedTokens: number; readonly model?: string };

/** Ignore telemetry belonging to a model other than the selected one. */
export function resolveActiveContextUsage<T extends ModelContextUsage>(input: {
  readonly model: string;
  readonly live?: T | null;
  readonly saved?: T | null;
  readonly savedModel?: string;
}): T | null {
  if (input.live?.model && input.live.model === input.model) return input.live;
  if (!input.saved) return null;
  const savedModel = input.saved.model ?? input.savedModel;
  return savedModel === undefined || savedModel === input.model ? input.saved : null;
}

/** A late stream from the previous model must not replace the selected model's context. */
export function reconcileContextUsage<T extends ModelContextUsage>(
  current: T | undefined,
  incoming: T | undefined,
  incomingModel: string | undefined,
  selectedModel: string | undefined,
): T | undefined {
  if (selectedModel && incomingModel !== selectedModel) return current;
  return incoming === undefined ? undefined : { ...incoming, ...(incomingModel ? { model: incomingModel } : {}) };
}

/**
 * Replace live run contextUsage after compaction or a session_usage snapshot.
 * Unlike reconcileContextUsage, an omitted incomingModel does not preserve stale
 * pre-compaction tokens, and undefined incoming clears stale run-level usage.
 */
export function replaceRunContextUsage<T extends ModelContextUsage>(
  current: T | undefined,
  incoming: T | undefined,
  incomingModel: string | undefined,
  selectedModel: string | undefined,
): T | undefined {
  const effectiveIncomingModel = incomingModel ?? incoming?.model;
  if (selectedModel && effectiveIncomingModel && effectiveIncomingModel !== selectedModel) {
    return current;
  }
  if (incoming === undefined) return undefined;
  return {
    ...incoming,
    ...(effectiveIncomingModel ? { model: effectiveIncomingModel } : {}),
  };
}

export function resolveDisplayContextWindow(
  usageContextWindow?: number,
  modelContextWindow?: number,
): { readonly tokens: number; readonly estimated: boolean } {
  const reported = [usageContextWindow, modelContextWindow].find(isValidContextWindow);
  return reported === undefined
    ? { tokens: DEFAULT_CONTEXT_WINDOW_TOKENS, estimated: true }
    : { tokens: reported, estimated: false };
}

function isValidContextWindow(value: number | undefined): value is number {
  return value !== undefined
    && Number.isSafeInteger(value)
    && value > 0
    && value <= 10_000_000;
}
