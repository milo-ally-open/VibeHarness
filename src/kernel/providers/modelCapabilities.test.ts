import { expect, test } from "bun:test";
import { readProviderModelReasoningCapabilities } from "./modelCapabilities.js";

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
      { value: "low" },
      { value: "medium" },
      { value: "high" },
    ],
    recommendedReasoningEffort: "medium",
  });

  expect(readProviderModelReasoningCapabilities({
    id: "custom-model",
    reasoningEfforts: [{ value: "low", label: "低" }, { value: "max", label: "最大" }],
    recommendedReasoningEffort: "low",
  })).toEqual({
    reasoningEfforts: [
      { value: "low", label: "低" },
      { value: "max", label: "最大" },
    ],
    recommendedReasoningEffort: "low",
  });
});

test("omits reasoning capabilities when provider does not advertise any levels", () => {
  expect(readProviderModelReasoningCapabilities({
    id: "plain-model",
    recommended_reasoning_effort: "high",
  })).toEqual({});
});
