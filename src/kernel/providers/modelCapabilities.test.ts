import { expect, test } from "bun:test";
import {
  knownModelReasoningCapabilities,
  readProviderModelReasoningCapabilities,
  readProviderTokenLimit,
  resolveModelReasoningCapabilities,
} from "./modelCapabilities.js";

test("accepts only finite positive safe provider token limits", () => {
  expect(readProviderTokenLimit(128_000)).toBe(128_000);
  for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 10_000_001, "128000"]) {
    expect(readProviderTokenLimit(invalid)).toBeUndefined();
  }
});

test("normalizes reasoning effort arrays and default levels from provider model catalogs", () => {
  expect(readProviderModelReasoningCapabilities({
    id: "codex-model",
    supported_reasoning_levels: [
      { effort: "low", description: "Fast" },
      { effort: "medium", description: "Balanced" },
      { effort: "high", description: "Deep" },
    ],
    default_reasoning_level: "medium",
  })).toEqual({
    reasoningEfforts: [
      { value: "low", label: "低" },
      { value: "medium", label: "中" },
      { value: "high", label: "高" },
    ],
    recommendedReasoningEffort: "medium",
  });

  expect(readProviderModelReasoningCapabilities({
    id: "custom-model",
    reasoningEfforts: [{ value: "low", label: "Low" }, { value: "max", label: "Max" }],
    recommendedReasoningEffort: "low",
  })).toEqual({
    reasoningEfforts: [
      { value: "low", label: "Low" },
      { value: "max", label: "Max" },
    ],
    recommendedReasoningEffort: "low",
  });
});

test("omits advertised reasoning capabilities when provider does not expose any levels", () => {
  expect(readProviderModelReasoningCapabilities({
    id: "plain-model",
    recommended_reasoning_effort: "high",
  })).toEqual({});
});

test("provides verified model-level fallback capabilities for GPT and DeepSeek series", () => {
  expect(knownModelReasoningCapabilities("deepseek-flash")).toEqual({
    reasoningEfforts: [
      { value: "low", label: "低" },
      { value: "high", label: "高" },
      { value: "max", label: "最大" },
    ],
    recommendedReasoningEffort: "low",
  });
  expect(knownModelReasoningCapabilities("deepseek-v4-pro").recommendedReasoningEffort).toBe("high");

  expect(knownModelReasoningCapabilities("GPT-6.3-Astra")).toEqual({
    reasoningEfforts: [
      { value: "low", label: "低" },
      { value: "medium", label: "中" },
      { value: "high", label: "高" },
      { value: "xhigh", label: "极高" },
      { value: "max", label: "最大" },
    ],
    recommendedReasoningEffort: "medium",
  });
  expect(knownModelReasoningCapabilities("GPT-6.2-Astra").recommendedReasoningEffort).toBe("medium");
  expect(knownModelReasoningCapabilities("GPT-6-Astra").recommendedReasoningEffort).toBe("medium");
  expect(knownModelReasoningCapabilities("GPT-6.2-Sol")).toEqual({
    reasoningEfforts: [
      { value: "low", label: "低" },
      { value: "medium", label: "中" },
      { value: "high", label: "高" },
      { value: "xhigh", label: "极高" },
      { value: "max", label: "最大" },
    ],
    recommendedReasoningEffort: "low",
  });
  expect(knownModelReasoningCapabilities("GPT-6.1-Sol").recommendedReasoningEffort).toBe("medium");
  expect(knownModelReasoningCapabilities("GPT-6.1 Terra").reasoningEfforts?.map((x) => x.value)).toEqual([
    "low", "medium", "high", "xhigh", "max", "ultra",
  ]);
  expect(knownModelReasoningCapabilities("GPT-6-Sol").reasoningEfforts?.map((x) => x.value)).toEqual([
    "none", "low", "medium", "high", "xhigh", "max",
  ]);
  expect(knownModelReasoningCapabilities("GPT-6-Luna").reasoningEfforts?.map((x) => x.value)).toEqual([
    "none", "low", "medium", "high", "xhigh", "max",
  ]);
  expect(knownModelReasoningCapabilities("GPT-5.6-Luna").reasoningEfforts?.map((x) => x.value)).toEqual([
    "none", "low", "medium", "high", "xhigh", "max",
  ]);
  expect(knownModelReasoningCapabilities("claude-opus-5-6").reasoningEfforts?.map((x) => x.value)).toEqual([
    "low", "medium", "high", "xhigh", "max",
  ]);
  expect(knownModelReasoningCapabilities("claude-haiku-5-5").recommendedReasoningEffort).toBe("low");
  expect(knownModelReasoningCapabilities("gemini-4-carbon").reasoningEfforts?.map((x) => x.value)).toEqual([
    "low", "medium", "high", "xhigh",
  ]);
  expect(knownModelReasoningCapabilities("gemini-helium").reasoningEfforts?.map((x) => x.value)).toEqual([
    "minimal", "low", "medium", "high", "xhigh",
  ]);
  expect(knownModelReasoningCapabilities("gemini-3.8-flash").recommendedReasoningEffort).toBe("low");
  expect(knownModelReasoningCapabilities("unknown-custom-model")).toEqual({});

  // Provider-advertised values still take precedence over known fallbacks.
  expect(resolveModelReasoningCapabilities("GPT-6-Luna", {
    reasoningEfforts: [{ value: "high", label: "High" }],
    recommendedReasoningEffort: "high",
  })).toEqual({
    reasoningEfforts: [{ value: "high", label: "High" }],
    recommendedReasoningEffort: "high",
  });
});
