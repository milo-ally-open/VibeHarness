import type { ReasoningEffortOption } from "@vibeharness/sdk";

export type ProviderModelReasoningCapabilities = {
  readonly reasoningEfforts?: ReasoningEffortOption[];
  readonly recommendedReasoningEffort?: string;
};

/** Normalize reasoning capabilities advertised by common provider model catalog shapes. */
export function readProviderModelReasoningCapabilities(
  model: Readonly<Record<string, unknown>>,
): ProviderModelReasoningCapabilities {
  const raw = model.reasoning_efforts ?? model.reasoningEfforts ?? model.supported_reasoning_efforts
    ?? model.reasoning_effort_options ?? model.reasoningEffortOptions ?? model.supported_reasoning_levels;
  const reasoningEfforts = Array.isArray(raw) ? raw.flatMap((entry): ReasoningEffortOption[] => {
    if (typeof entry === "string" && entry.trim()) return [{ value: entry.trim() }];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const value = typeof record.value === "string"
      ? record.value
      : typeof record.id === "string"
        ? record.id
        : record.effort;
    if (typeof value !== "string" || !value.trim()) return [];
    return [{
      value: value.trim(),
      ...(typeof record.label === "string" && record.label.trim() ? { label: record.label.trim() } : {}),
    }];
  }) : [];
  const recommended = model.recommended_reasoning_effort
    ?? model.recommendedReasoningEffort
    ?? model.default_reasoning_level
    ?? model.defaultReasoningLevel;
  return {
    ...(reasoningEfforts.length ? { reasoningEfforts } : {}),
    ...(typeof recommended === "string" && reasoningEfforts.some((item) => item.value === recommended)
      ? { recommendedReasoningEffort: recommended }
      : {}),
  };
}
