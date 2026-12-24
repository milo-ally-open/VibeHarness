/**
 * Normalize user-entered URLs or search queries into safe http(s) URLs.
 */
export function normalizeBrowserAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^(localhost|127\.0\.0\.1|\[::1\]):/i.test(trimmed)) {
    // Reject non-HTTP(S) schemes like javascript:, file:, data:
    return "";
  }

  if (!/\s/.test(trimmed)) {
    if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/.*)?$/i.test(trimmed)) {
      return `http://${trimmed}`;
    }
    if (/^[^\s/]+\.[^\s/]+(?:\/.*)?$/i.test(trimmed)) {
      return `https://${trimmed}`;
    }
  }

  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}
