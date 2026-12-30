/** Read a provider token count without allowing malformed values into runtime accounting. */
export function readTokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

/** Add provider token counters while keeping the result in JavaScript's exact integer range. */
export function sumTokenCounts(...values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    const count = readTokenCount(value);
    if (count === undefined) continue;
    total = Math.min(Number.MAX_SAFE_INTEGER, total + count);
  }
  return total;
}

/** Split an inclusive provider prompt count into bounded, disjoint input buckets. */
export function normalizeInclusiveInputUsage(
  totalValue: unknown,
  cacheReadValue?: unknown,
  cacheWriteValue?: unknown,
): {
  readonly inputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
} {
  const total = readTokenCount(totalValue);
  if (total === undefined) return { inputTokens: 0 };

  const cacheRead = readTokenCount(cacheReadValue);
  const cacheWrite = readTokenCount(cacheWriteValue);
  let remaining = total;
  const boundedCacheRead = cacheRead === undefined ? undefined : Math.min(cacheRead, remaining);
  if (boundedCacheRead !== undefined) remaining -= boundedCacheRead;
  const boundedCacheWrite = cacheWrite === undefined ? undefined : Math.min(cacheWrite, remaining);
  if (boundedCacheWrite !== undefined) remaining -= boundedCacheWrite;

  return {
    inputTokens: remaining,
    ...(boundedCacheRead === undefined ? {} : { cacheReadTokens: boundedCacheRead }),
    ...(boundedCacheWrite === undefined ? {} : { cacheWriteTokens: boundedCacheWrite }),
  };
}
