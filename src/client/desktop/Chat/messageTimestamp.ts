import type { Locale } from "../I18n/i18n.js";

const formatters = new Map<Locale, Intl.DateTimeFormat>();

function getFormatter(locale: Locale): Intl.DateTimeFormat {
  let formatter = formatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    formatters.set(locale, formatter);
  }
  return formatter;
}

/** Format a message timestamp as an absolute local date+time string (never relative). */
export function formatMessageTimestamp(
  value?: string | number,
  locale: Locale = "zh-CN",
): string {
  if (value === undefined || value === null || value === "") return "";
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  return getFormatter(locale).format(new Date(ms));
}
