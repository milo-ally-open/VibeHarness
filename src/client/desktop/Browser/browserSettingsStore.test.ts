import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, expect, test } from "bun:test";

const require = createRequire(import.meta.url);
const {
  createBrowserSettingsStore,
  DEFAULT_BROWSER_SETTINGS,
} = require("./browserSettingsStore.cjs") as {
  createBrowserSettingsStore(options: { getFilePath: () => string }): {
    getSettings(): Record<string, unknown>;
    updateSettings(patch: Record<string, unknown>): Record<string, unknown>;
  };
  DEFAULT_BROWSER_SETTINGS: Record<string, unknown>;
};

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("browserSettingsStore persists sanitized browser settings and reloads cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vh-browser-settings-"));
  dirs.push(dir);
  const filePath = join(dir, "browser-settings.json");

  const store = createBrowserSettingsStore({ getFilePath: () => filePath });
  expect(store.getSettings()).toEqual(DEFAULT_BROWSER_SETTINGS);
  expect(store.getSettings().useEmbeddedBrowserForOAuth).toBe(true);

  const updated = store.updateSettings({
    openLinksInEmbeddedBrowser: false,
    useEmbeddedBrowserForOAuth: true,
    searchEngine: "bing",
    homeUrl: "github.com",
    userAgentMode: "desktop_chrome",
    pageZoom: 0.85,
  });
  expect(updated).toMatchObject({
    openLinksInEmbeddedBrowser: false,
    useEmbeddedBrowserForOAuth: true,
    searchEngine: "bing",
    homeUrl: "https://github.com",
    userAgentMode: "desktop_chrome",
    pageZoom: 0.85,
  });

  const reloaded = createBrowserSettingsStore({ getFilePath: () => filePath });
  expect(reloaded.getSettings()).toEqual(updated);
});

test("search engine changes follow the homepage while preserving custom URLs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vh-browser-home-"));
  dirs.push(dir);
  const store = createBrowserSettingsStore({ getFilePath: () => join(dir, "settings.json") });
  expect(store.updateSettings({ searchEngine: "duckduckgo" })).toMatchObject({
    searchEngine: "duckduckgo", homeUrl: "https://duckduckgo.com",
  });
  expect(store.updateSettings({ searchEngine: "baidu" })).toMatchObject({
    homeUrl: "https://www.baidu.com",
  });
  store.updateSettings({ homeUrl: "https://example.com/start" });
  expect(store.updateSettings({ searchEngine: "bing" })).toMatchObject({
    searchEngine: "bing", homeUrl: "https://example.com/start",
  });
  expect(store.updateSettings({ searchEngine: "google", homeUrl: "https://example.org" }))
    .toMatchObject({ homeUrl: "https://example.org" });
});

test("browserSettingsStore migrates the old OAuth default and preserves an explicit choice", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vh-browser-oauth-settings-"));
  dirs.push(dir);
  const filePath = join(dir, "browser-settings.json");
  await writeFile(filePath, JSON.stringify({
    ...DEFAULT_BROWSER_SETTINGS,
    useEmbeddedBrowserForOAuth: false,
  }));

  const store = createBrowserSettingsStore({ getFilePath: () => filePath });
  expect(store.getSettings().useEmbeddedBrowserForOAuth).toBe(true);
  expect(JSON.parse(await readFile(filePath, "utf8")).oauthBrowserPreferenceVersion).toBe(1);

  store.updateSettings({ useEmbeddedBrowserForOAuth: false });
  const reloaded = createBrowserSettingsStore({ getFilePath: () => filePath });
  expect(reloaded.getSettings().useEmbeddedBrowserForOAuth).toBe(false);
});
