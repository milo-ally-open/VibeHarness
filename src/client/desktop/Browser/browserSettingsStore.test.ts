import { mkdtemp, rm } from "node:fs/promises";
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
  // System browsers support provider OAuth policies that reject embedded user agents.
  expect(store.getSettings().useEmbeddedBrowserForOAuth).toBe(false);

  const updated = store.updateSettings({
    openLinksInEmbeddedBrowser: false,
    useEmbeddedBrowserForOAuth: true,
    searchEngine: "bing",
    homeUrl: "github.com",
    userAgentMode: "desktop_chrome",
  });
  expect(updated).toMatchObject({
    openLinksInEmbeddedBrowser: false,
    useEmbeddedBrowserForOAuth: true,
    searchEngine: "bing",
    homeUrl: "https://github.com",
    userAgentMode: "desktop_chrome",
  });

  const reloaded = createBrowserSettingsStore({ getFilePath: () => filePath });
  expect(reloaded.getSettings()).toEqual(updated);
});
