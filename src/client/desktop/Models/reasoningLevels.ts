/** UI counterpart of the Agent reasoning catalog, kept aligned with provider-supported values. */
export type ReasoningLevel = { readonly value: string; readonly label: string };

const modelLevels: ReadonlyArray<{
  readonly match: RegExp;
  readonly values: readonly string[];
  readonly recommended: string;
}> = [
  { match: /deepseek-v4[.-]1-flash/i, values: ["low", "high", "max"], recommended: "low" },
  { match: /deepseek-v4-pro/i, values: ["low", "high", "max"], recommended: "low" },
  { match: /deepseek-v4-flash/i, values: ["low", "high", "max"], recommended: "low" },
  { match: /deepseek-flash/i, values: ["low", "high", "max"], recommended: "low" },
  { match: /glm-5\.[234]|kimi[-_ ]?k3/i, values: ["low", "high", "max"], recommended: "low" },
  { match: /gpt-5\.6/i, values: ["none", "low", "medium", "high", "xhigh", "max", "ultra"], recommended: "medium" },
  { match: /gpt-5\.3-codex/i, values: ["low", "medium", "high", "xhigh"], recommended: "medium" },
  { match: /gpt-5\.4-pro/i, values: ["medium", "high", "xhigh"], recommended: "medium" },
  { match: /gpt-5\.4/i, values: ["none", "low", "medium", "high", "xhigh"], recommended: "medium" },
  { match: /claude-(fable|opus|sonnet|mythos)-5/i, values: ["low", "medium", "high", "xhigh", "max"], recommended: "medium" },
  { match: /grok-4\.6/i, values: ["low", "medium", "high", "xhigh"], recommended: "medium" },
];

const labels: Readonly<Record<string, string>> = {
  none: "关闭", minimal: "最小", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大", ultra: "Ultra",
};

export function reasoningLevelsFor(modelId: string): ReasoningLevel[] {
  const values = modelLevels.find((entry) => entry.match.test(modelId))?.values ?? ["minimal", "low", "medium", "high"];
  return values.map((value) => ({ value, label: labels[value] ?? value }));
}

export function recommendedReasoningEffortFor(modelId: string): string {
  return modelLevels.find((entry) => entry.match.test(modelId))?.recommended ?? "medium";
}
