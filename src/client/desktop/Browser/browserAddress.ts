export type BrowserSearchEngine = "google" | "bing" | "duckduckgo" | "baidu";

/** Decode readable Unicode for the address bar only. Keep URL delimiters and controls escaped. */
export function displayBrowserAddress(url: string): string {
  return url.replace(/%[c-f][0-9a-f](?:%[89ab][0-9a-f]){1,3}/gi, (encoded) => {
    try {
      const decoded = decodeURIComponent(encoded);
      return /^[\p{L}\p{N}\p{M}]+$/u.test(decoded) ? decoded : encoded;
    } catch {
      return encoded;
    }
  });
}

function searchUrlForEngine(query: string, engine: BrowserSearchEngine): string {
  const encoded = encodeURIComponent(query);
  switch (engine) {
    case "bing":
      return `https://www.bing.com/search?q=${encoded}`;
    case "duckduckgo":
      return `https://duckduckgo.com/?q=${encoded}`;
    case "baidu":
      return `https://www.baidu.com/s?wd=${encoded}`;
    case "google":
    default:
      return `https://www.google.com/search?q=${encoded}`;
  }
}

export function normalizeBrowserAddress(
  raw: string,
  searchEngine: BrowserSearchEngine = "google",
): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^(localhost|127\.0\.0\.1|\[::1\]):/i.test(trimmed)) {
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
  return searchUrlForEngine(trimmed, searchEngine);
}
