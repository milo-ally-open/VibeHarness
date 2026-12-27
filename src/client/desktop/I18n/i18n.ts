import { useEffect, useSyncExternalStore } from "react";
import { en } from "./locales/en.js";
import { ja } from "./locales/ja.js";
import { ko } from "./locales/ko.js";
import { reasoningLabels } from "./locales/reasoning.js";
import {
  builtinWorkflowDescriptionsByChinese,
  builtinWorkflowNodeNamesByChinese,
  builtinWorkflowProfileNames,
  builtinWorkflowRoleNames,
} from "./locales/workflowBuiltins.js";
import { zhCN, type TranslationKey } from "./locales/zhCN.js";
import { localeLabels, locales, normalizeLocale, type Locale } from "./types.js";

export { localeLabels, locales, normalizeLocale, type Locale, type TranslationKey };

const translations: Record<Locale, Record<TranslationKey, string>> = {
  "zh-CN": zhCN,
  ja,
  en,
  ko,
};

const storageKey = "vibeharness.locale";
let currentLocale: Locale = readStoredLocale();
const listeners = new Set<() => void>();

function readStoredLocale(): Locale {
  if (typeof localStorage === "undefined") return "zh-CN";
  return normalizeLocale(localStorage.getItem(storageKey));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setLocale(locale: Locale): void {
  const next = normalizeLocale(locale);
  if (next === currentLocale) return;
  currentLocale = next;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(storageKey, next);
  }
  if (typeof document !== "undefined") document.documentElement.lang = next;
  for (const listener of listeners) listener();
}

export function translate(key: string, values?: Record<string, string | number>): string {
  let value = translations[currentLocale][key as TranslationKey]
    ?? zhCN[key as TranslationKey]
    ?? key;
  if (values) {
    for (const [name, replacement] of Object.entries(values)) {
      value = value.replaceAll(`{${name}}`, String(replacement));
    }
  }
  return value;
}

export function translateReasoningEffort(value: string, fallback: string): string {
  return reasoningLabels[currentLocale][value] ?? fallback;
}

export function translateWorkflowProfileName(id: string, fallbackName?: string): string {
  const mapped = Object.hasOwn(builtinWorkflowProfileNames, id)
    ? builtinWorkflowProfileNames[id as keyof typeof builtinWorkflowProfileNames]
    : undefined;
  if (mapped) return mapped[currentLocale];
  if (fallbackName && builtinWorkflowNodeNamesByChinese[fallbackName]) {
    return builtinWorkflowNodeNamesByChinese[fallbackName][currentLocale];
  }
  return fallbackName || id;
}

export function translateWorkflowNodeName(name: string): string {
  return builtinWorkflowNodeNamesByChinese[name]?.[currentLocale] ?? name;
}

export function translateWorkflowNodeDescription(description: string): string {
  return builtinWorkflowDescriptionsByChinese[description]?.[currentLocale] ?? description;
}

export function translateWorkflowRoleName(roleId: string, fallbackName?: string): string {
  return builtinWorkflowRoleNames[roleId]?.[currentLocale] ?? fallbackName ?? roleId;
}

export function translateCategoryLabel(category: string): string {
  if (category === "我的") return translate("plugins.mine");
  if (category === "第三方") return translate("market.thirdParty");
  return category;
}

export function useLocale(): Locale {
  const locale = useSyncExternalStore<Locale>(subscribe, () => currentLocale, () => "zh-CN");
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return locale;
}

export function intlLocale(): string {
  return currentLocale;
}

export function formatDate(date: Date | number, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(currentLocale, options).format(date);
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat(currentLocale).format(value);
}
