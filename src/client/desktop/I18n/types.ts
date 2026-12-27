export const locales = ["zh-CN", "ja", "en", "ko"] as const;
export type Locale = (typeof locales)[number];

export const localeLabels: Record<Locale, string> = {
  "zh-CN": "简体中文",
  ja: "日本語",
  en: "English",
  ko: "한국어",
};

export function normalizeLocale(value: unknown): Locale {
  if (typeof value !== "string") return "zh-CN";
  if (locales.includes(value as Locale)) return value as Locale;
  const lower = value.toLowerCase();
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("ko")) return "ko";
  if (lower.startsWith("en")) return "en";
  if (lower.startsWith("zh")) return "zh-CN";
  return "zh-CN";
}
