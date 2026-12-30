import type { ReasoningEffortOption } from "@vibeharness/sdk";

export type ProviderModelReasoningCapabilities = {
  readonly reasoningEfforts?: ReasoningEffortOption[];
  readonly recommendedReasoningEffort?: string;
};

export type ProviderModelReasoningCapabilitiesInput = {
  readonly reasoningEfforts?: readonly ReasoningEffortOption[] | undefined;
  readonly recommendedReasoningEffort?: string | undefined;
};

/** Provider catalogs are untrusted input. Ignore impossible token limits instead of poisoning budgets. */
export function readProviderTokenLimit(value: unknown): number | undefined {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value > 0
    && value <= 10_000_000
    ? value
    : undefined;
}

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "关闭",
  minimal: "最小",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
  ultra: "Ultra",
};

type KnownModelProfile = {
  readonly match: RegExp;
  readonly values: readonly string[];
  readonly recommended: string;
};

/**
 * Verified reasoning effort tiers for GPT and DeepSeek model families when a
 * provider catalog endpoint omits explicit reasoning capability metadata.
 * Ordered from most specific to most general.
 */
const KNOWN_REASONING_PROFILES: readonly KnownModelProfile[] = [
  // DeepSeek family: active API tiers are low / high / max (medium maps to high on server).
  { match: /^deepseek[-_ ]?v4(?:[.-]1)?[-_ ]?flash/i, values: ["low", "high", "max"], recommended: "low" },
  { match: /^deepseek[-_ ]?flash/i, values: ["low", "high", "max"], recommended: "low" },
  { match: /^deepseek[-_ ]?(?:v4[-_ ]?pro|v4|reasoner)/i, values: ["low", "high", "max"], recommended: "high" },

  // GPT-6 family (6.1+ Sol and Astra drop `none`; Terra adds `ultra`; 6.0 Sol/Luna & 5.6 Luna keep `none`).
  { match: /^gpt[-_ ]?6(?:\.[123])?[-_ ]?astra\b/i, values: ["low", "medium", "high", "xhigh", "max"], recommended: "medium" },
  { match: /^gpt[-_ ]?6\.2[-_ ]?sol\b/i, values: ["low", "medium", "high", "xhigh", "max"], recommended: "low" },
  { match: /^gpt[-_ ]?6\.1[-_ ]?sol\b/i, values: ["low", "medium", "high", "xhigh", "max"], recommended: "medium" },
  { match: /^gpt[-_ ]?6\.1[-_ ]?terra\b/i, values: ["low", "medium", "high", "xhigh", "max", "ultra"], recommended: "medium" },
  { match: /^gpt[-_ ]?6[-_ ]?sol\b/i, values: ["none", "low", "medium", "high", "xhigh", "max"], recommended: "medium" },
  { match: /^gpt[-_ ]?6[-_ ]?luna\b/i, values: ["none", "low", "medium", "high", "xhigh", "max"], recommended: "medium" },

  // GPT-5 family & Codex variants.
  { match: /^gpt[-_ ]?5\.6[-_ ]?luna\b/i, values: ["none", "low", "medium", "high", "xhigh", "max"], recommended: "medium" },
  { match: /^gpt[-_ ]?5\.6\b/i, values: ["none", "low", "medium", "high", "xhigh", "max", "ultra"], recommended: "medium" },
  { match: /^gpt[-_ ]?5\.4[-_ ]?pro\b/i, values: ["medium", "high", "xhigh"], recommended: "medium" },
  { match: /^gpt[-_ ]?5\.4\b/i, values: ["none", "low", "medium", "high", "xhigh"], recommended: "medium" },
  { match: /^gpt[-_ ]?5\.\d+[-_ ]?codex\b/i, values: ["low", "medium", "high", "xhigh"], recommended: "medium" },
  { match: /^gpt[-_ ]?5(?:\.\d+)?[-_ ]?(?:mini|nano)\b/i, values: ["minimal", "low", "medium", "high"], recommended: "low" },
  { match: /^gpt[-_ ]?5(?:\.\d+)?\b/i, values: ["minimal", "low", "medium", "high"], recommended: "medium" },

  // OpenAI o-series reasoning models.
  { match: /^o(?:1|3|4)(?:[-_ ]?(?:mini|pro))?\b/i, values: ["low", "medium", "high"], recommended: "medium" },

  // Anthropic Claude family: adaptive thinking effort tiers.
  { match: /^claude[-_ ]?(?:fable|opus|sonnet)[-_ ]?5(?:[.-]\d+)?\b/i, values: ["low", "medium", "high", "xhigh", "max"], recommended: "medium" },
  { match: /^claude[-_ ]?haiku[-_ ]?(?:4|5)(?:[.-]\d+)?\b/i, values: ["low", "medium", "high"], recommended: "low" },
  { match: /^claude[-_ ]?(?:opus|sonnet)[-_ ]?4(?:[.-]\d+)?\b/i, values: ["low", "medium", "high", "max"], recommended: "medium" },

  // Google Gemini family: Gemini 4 element models, Gemini 3 thinkingLevel, and Gemini 2.5 series.
  { match: /^gemini[-_ ]?(?:4[-_ ]?)?(?:hydrogen|neon|carbon|argon|argeon)\b/i, values: ["low", "medium", "high", "xhigh"], recommended: "medium" },
  { match: /^gemini[-_ ]?(?:4[-_ ]?)?helium\b/i, values: ["minimal", "low", "medium", "high", "xhigh"], recommended: "medium" },
  { match: /^gemini[-_ ]?3(?:\.\d+)?[-_ ]?(?:flash[-_ ]?lite|flash)\b/i, values: ["minimal", "low", "medium", "high"], recommended: "low" },
  { match: /^gemini[-_ ]?3(?:\.\d+)?/i, values: ["minimal", "low", "medium", "high"], recommended: "medium" },
  { match: /^gemini[-_ ]?2\.5[-_ ]?(?:flash[-_ ]?lite|flash)\b/i, values: ["low", "medium", "high"], recommended: "low" },
  { match: /^gemini[-_ ]?2\.5\b/i, values: ["low", "medium", "high"], recommended: "medium" },
];

export function formatReasoningEffortLabel(value: string): string {
  return EFFORT_LABELS[value] ?? value;
}

export function knownModelReasoningCapabilities(modelId: string): ProviderModelReasoningCapabilities {
  const normalized = modelId.trim().replace(/^(?:openai|deepseek|anthropic|google)\//i, "");
  const profile = KNOWN_REASONING_PROFILES.find((entry) => entry.match.test(normalized));
  if (!profile) return {};
  return {
    reasoningEfforts: profile.values.map((value) => ({
      value,
      label: formatReasoningEffortLabel(value),
    })),
    recommendedReasoningEffort: profile.recommended,
  };
}

/** Normalize reasoning capabilities advertised by common provider model catalog shapes. */
export function readProviderModelReasoningCapabilities(
  model: Readonly<Record<string, unknown>>,
): ProviderModelReasoningCapabilities {
  const raw = model.reasoning_efforts ?? model.reasoningEfforts ?? model.supported_reasoning_efforts
    ?? model.reasoning_effort_options ?? model.reasoningEffortOptions ?? model.supported_reasoning_levels;
  const reasoningEfforts = Array.isArray(raw) ? raw.flatMap((entry): ReasoningEffortOption[] => {
    if (typeof entry === "string" && entry.trim()) {
      const trimmed = entry.trim();
      return [{ value: trimmed, label: formatReasoningEffortLabel(trimmed) }];
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const value = typeof record.value === "string"
      ? record.value
      : typeof record.id === "string"
        ? record.id
        : record.effort;
    if (typeof value !== "string" || !value.trim()) return [];
    const trimmed = value.trim();
    const label = typeof record.label === "string" && record.label.trim()
      ? record.label.trim()
      : formatReasoningEffortLabel(trimmed);
    return [{ value: trimmed, label }];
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

/** Prefer provider-advertised capabilities, falling back to verified known model profiles. */
export function resolveModelReasoningCapabilities(
  modelId: string,
  advertised?: ProviderModelReasoningCapabilitiesInput,
): ProviderModelReasoningCapabilities {
  if (advertised?.reasoningEfforts?.length) {
    return {
      reasoningEfforts: [...advertised.reasoningEfforts],
      ...(advertised.recommendedReasoningEffort === undefined
        ? {}
        : { recommendedReasoningEffort: advertised.recommendedReasoningEffort }),
    };
  }
  const fallback = knownModelReasoningCapabilities(modelId);
  return {
    ...(fallback.reasoningEfforts === undefined ? {} : { reasoningEfforts: [...fallback.reasoningEfforts] }),
    ...(fallback.recommendedReasoningEffort === undefined
      ? {}
      : { recommendedReasoningEffort: fallback.recommendedReasoningEffort }),
  };
}
