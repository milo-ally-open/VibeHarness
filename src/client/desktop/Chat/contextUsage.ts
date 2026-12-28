export const DEFAULT_CONTEXT_WINDOW_TOKENS = 96_000;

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
