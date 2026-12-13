import type { Usage } from "@vibeharness/model";

/**
 * Sums per-request usage. Cache fields stay absent until at least one entry reports them,
 * so "provider does not report cache" never collapses into a misleading zero.
 */
export function sumUsage(entries: Iterable<Usage>): Usage {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let sawCacheRead = false;
  let sawCacheWrite = false;
  for (const entry of entries) {
    inputTokens += entry.inputTokens;
    outputTokens += entry.outputTokens;
    if (entry.cacheReadTokens !== undefined) {
      cacheReadTokens += entry.cacheReadTokens;
      sawCacheRead = true;
    }
    if (entry.cacheWriteTokens !== undefined) {
      cacheWriteTokens += entry.cacheWriteTokens;
      sawCacheWrite = true;
    }
  }
  return {
    inputTokens,
    outputTokens,
    ...(sawCacheRead ? { cacheReadTokens } : {}),
    ...(sawCacheWrite ? { cacheWriteTokens } : {}),
  };
}

/**
 * Share of prompt tokens served from the provider cache, in [0, 1].
 * Returns 0 when the provider reports no cache reads at all.
 */
export function cacheHitRate(usage: Usage): number {
  const cacheRead = usage.cacheReadTokens ?? 0;
  const promptTokens = usage.inputTokens + cacheRead + (usage.cacheWriteTokens ?? 0);
  return promptTokens === 0 ? 0 : cacheRead / promptTokens;
}

/** Prices are caller-supplied config: the kernel intentionally ships no price table. */
export interface ModelPrices {
  readonly inputPerMTok: number;
  readonly outputPerMTok: number;
  readonly cacheReadPerMTok?: number;
  readonly cacheWritePerMTok?: number;
}

/** Estimated cost in the price table's currency. Cache reads/writes default to the input price. */
export function estimateCost(usage: Usage, prices: ModelPrices): number {
  const perMillion = (tokens: number | undefined, pricePerMTok: number | undefined): number =>
    ((tokens ?? 0) / 1_000_000) * (pricePerMTok ?? 0);
  return (
    perMillion(usage.inputTokens, prices.inputPerMTok) +
    perMillion(usage.outputTokens, prices.outputPerMTok) +
    perMillion(usage.cacheReadTokens, prices.cacheReadPerMTok ?? prices.inputPerMTok) +
    perMillion(usage.cacheWriteTokens, prices.cacheWritePerMTok ?? prices.inputPerMTok)
  );
}
