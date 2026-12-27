const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const SEARCH_ENGINES = new Set(["google", "bing", "duckduckgo", "baidu"]);
const USER_AGENT_MODES = new Set(["default", "desktop_chrome"]);
const ENGINE_HOME_URLS = Object.freeze({
  google: "https://www.google.com",
  bing: "https://www.bing.com",
  duckduckgo: "https://duckduckgo.com",
  baidu: "https://www.baidu.com",
});

function isEngineHomeUrl(value) {
  return Object.values(ENGINE_HOME_URLS).some((url) =>
    value.replace(/\/$/, "").toLowerCase() === url.toLowerCase());
}

const DEFAULT_BROWSER_SETTINGS = Object.freeze({
  openLinksInEmbeddedBrowser: true,
  useEmbeddedBrowserForOAuth: false,
  persistCookiesAndStorage: true,
  searchEngine: "google",
  homeUrl: "https://www.google.com",
  userAgentMode: "default",
  blockPopups: false,
  pageZoom: 1,
});

function sanitizeHomeUrl(raw) {
  if (typeof raw !== "string") return DEFAULT_BROWSER_SETTINGS.homeUrl;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_BROWSER_SETTINGS.homeUrl;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[^\s/]+\.[^\s/]+(?:\/.*)?$/i.test(trimmed)) return `https://${trimmed}`;
  return DEFAULT_BROWSER_SETTINGS.homeUrl;
}

function sanitizePageZoom(raw) {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_BROWSER_SETTINGS.pageZoom;
  return Number(Math.min(1.5, Math.max(0.5, numeric)).toFixed(2));
}

function normalizeBrowserSettings(raw, base = DEFAULT_BROWSER_SETTINGS) {
  const input = raw && typeof raw === "object" ? raw : {};
  const merged = { ...base, ...input };
  return {
    openLinksInEmbeddedBrowser: Boolean(merged.openLinksInEmbeddedBrowser),
    useEmbeddedBrowserForOAuth: Boolean(merged.useEmbeddedBrowserForOAuth),
    persistCookiesAndStorage: Boolean(merged.persistCookiesAndStorage),
    searchEngine: SEARCH_ENGINES.has(merged.searchEngine)
      ? merged.searchEngine
      : DEFAULT_BROWSER_SETTINGS.searchEngine,
    homeUrl: sanitizeHomeUrl(merged.homeUrl),
    userAgentMode: USER_AGENT_MODES.has(merged.userAgentMode)
      ? merged.userAgentMode
      : DEFAULT_BROWSER_SETTINGS.userAgentMode,
    blockPopups: Boolean(merged.blockPopups),
    pageZoom: sanitizePageZoom(merged.pageZoom),
  };
}

function createBrowserSettingsStore({ getFilePath }) {
  let cached = null;

  function loadFromDisk() {
    const filePath = getFilePath();
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      cached = normalizeBrowserSettings(parsed);
    } catch {
      cached = { ...DEFAULT_BROWSER_SETTINGS };
    }
    return { ...cached };
  }

  function getSettings() {
    if (!cached) return loadFromDisk();
    return { ...cached };
  }

  function updateSettings(patch) {
    const current = getSettings();
    const changes = patch && typeof patch === "object" ? { ...patch } : {};
    if (SEARCH_ENGINES.has(changes.searchEngine) && changes.searchEngine !== current.searchEngine
      && !Object.hasOwn(changes, "homeUrl") && isEngineHomeUrl(current.homeUrl)) {
      changes.homeUrl = ENGINE_HOME_URLS[changes.searchEngine];
    }
    const next = normalizeBrowserSettings(changes, current);
    cached = next;
    const filePath = getFilePath();
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tempPath = `${filePath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tempPath, JSON.stringify(next, null, 2), "utf8");
      fs.renameSync(tempPath, filePath);
    } finally {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup failure
      }
    }
    return { ...next };
  }

  return {
    getSettings,
    updateSettings,
  };
}

module.exports = {
  createBrowserSettingsStore,
  DEFAULT_BROWSER_SETTINGS,
  normalizeBrowserSettings,
};
