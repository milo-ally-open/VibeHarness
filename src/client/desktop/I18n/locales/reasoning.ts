import type { Locale } from "../types.js";

export const reasoningLabels: Record<Locale, Record<string, string>> = {
  "zh-CN": {
    none: "关闭",
    minimal: "最小",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    max: "最大",
  },
  ja: {
    none: "オフ",
    minimal: "最小",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "非常に高い",
    max: "最大",
  },
  en: {
    none: "Off",
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra high",
    max: "Maximum",
  },
  ko: {
    none: "끔",
    minimal: "최소",
    low: "낮음",
    medium: "중간",
    high: "높음",
    xhigh: "매우 높음",
    max: "최대",
  },
};
