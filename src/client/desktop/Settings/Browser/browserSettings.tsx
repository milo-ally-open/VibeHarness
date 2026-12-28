import { useEffect, useState } from "react";
import { LuCookie, LuGlobe, LuRefreshCw, LuTrash2 } from "react-icons/lu";
import { translate } from "../../I18n/i18n.js";
import { CustomSelect } from "../customSelect.js";
import { normalizeBrowserAddress } from "../../Browser/browserAddress.js";
import "./browserSettings.css";

export type BrowserSettingsData = {
  readonly openLinksInEmbeddedBrowser: boolean;
  readonly useEmbeddedBrowserForOAuth: boolean;
  readonly persistCookiesAndStorage: boolean;
  readonly searchEngine: "google" | "bing" | "duckduckgo" | "baidu";
  readonly homeUrl: string;
  readonly userAgentMode: "default" | "desktop_chrome";
  readonly blockPopups: boolean;
};

type CookieSummary = {
  readonly count: number;
  readonly domains: ReadonlyArray<{ readonly domain: string; readonly count: number }>;
};

const DEFAULT_SETTINGS: BrowserSettingsData = {
  openLinksInEmbeddedBrowser: true,
  useEmbeddedBrowserForOAuth: true,
  persistCookiesAndStorage: true,
  searchEngine: "google",
  homeUrl: "https://www.google.com",
  userAgentMode: "default",
  blockPopups: false,
};

export function BrowserSettingsView({
  onOpenBrowser,
}: {
  readonly onOpenBrowser?: (url?: string) => void;
}) {
  const desktopBrowser = typeof window !== "undefined" ? window.vibeHarness?.browser : undefined;
  const [settings, setSettings] = useState<BrowserSettingsData>(DEFAULT_SETTINGS);
  const [homeDraft, setHomeDraft] = useState(DEFAULT_SETTINGS.homeUrl);
  const [cookies, setCookies] = useState<CookieSummary>({ count: 0, domains: [] });
  const [loadingCookies, setLoadingCookies] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  async function refreshCookies() {
    if (!desktopBrowser?.listCookies) return;
    setLoadingCookies(true);
    try {
      const next = await desktopBrowser.listCookies();
      setCookies(next);
    } catch {
      // Ignore bridge unavailability
    } finally {
      setLoadingCookies(false);
    }
  }

  useEffect(() => {
    if (!desktopBrowser?.getSettings) return;
    void desktopBrowser.getSettings().then((loaded) => {
      setSettings(loaded);
      setHomeDraft(loaded.homeUrl);
    }).catch(() => undefined);
    void refreshCookies();
  }, [desktopBrowser]);

  async function applyPatch(patch: Partial<BrowserSettingsData>) {
    setSettings((current) => ({ ...current, ...patch }));
    if (!desktopBrowser?.updateSettings) return;
    try {
      const saved = await desktopBrowser.updateSettings(patch);
      setSettings(saved);
      setHomeDraft(saved.homeUrl);
      setStatusMessage(translate("browserSettings.saved"));
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : translate("browserSettings.saveFailed"));
    }
  }

  async function handleClearCookies(domain?: string) {
    if (!desktopBrowser?.clearCookies) return;
    setLoadingCookies(true);
    try {
      const next = await desktopBrowser.clearCookies(domain);
      setCookies(next);
      setStatusMessage(domain
        ? translate("browserSettings.clearedDomain", { domain })
        : translate("browserSettings.clearedAllCookies"));
    } finally {
      setLoadingCookies(false);
    }
  }

  async function handleClearStorage() {
    if (!desktopBrowser?.clearStorage) return;
    setLoadingCookies(true);
    try {
      const next = await desktopBrowser.clearStorage();
      setCookies(next);
      setStatusMessage(translate("browserSettings.clearedAllStorage"));
    } finally {
      setLoadingCookies(false);
    }
  }

  return (
    <div className="mc-settings__inner">
      <section className="mc-settings__section">
        <header className="mc-settings__sectionhead">
          <h2>{translate("browserSettings.behaviorTitle")}</h2>
          <p>{translate("browserSettings.behaviorDesc")}</p>
        </header>

        <div className="mc-settings__row">
          <div>
            <strong>{translate("browserSettings.openInEmbedded")}</strong>
            <span>{translate("browserSettings.openInEmbeddedDesc")}</span>
          </div>
          <label className="mc-wallpaper__toggle">
            <input
              type="checkbox"
              checked={settings.openLinksInEmbeddedBrowser}
              onChange={(event) => void applyPatch({ openLinksInEmbeddedBrowser: event.target.checked })}
            />
          </label>
        </div>

        <div className="mc-settings__row">
          <div>
            <strong>{translate("browserSettings.oauthInEmbedded")}</strong>
            <span>{translate("browserSettings.oauthInEmbeddedDesc")}</span>
          </div>
          <label className="mc-wallpaper__toggle">
            <input
              type="checkbox"
              checked={settings.useEmbeddedBrowserForOAuth}
              onChange={(event) => void applyPatch({ useEmbeddedBrowserForOAuth: event.target.checked })}
            />
          </label>
        </div>

        <div className="mc-settings__row">
          <div>
            <strong>{translate("browserSettings.persistStorage")}</strong>
            <span>{translate("browserSettings.persistStorageDesc")}</span>
          </div>
          <label className="mc-wallpaper__toggle">
            <input
              type="checkbox"
              checked={settings.persistCookiesAndStorage}
              onChange={(event) => void applyPatch({ persistCookiesAndStorage: event.target.checked })}
            />
          </label>
        </div>

        <div className="mc-settings__row">
          <div>
            <strong>{translate("browserSettings.blockPopups")}</strong>
            <span>{translate("browserSettings.blockPopupsDesc")}</span>
          </div>
          <label className="mc-wallpaper__toggle">
            <input
              type="checkbox"
              checked={settings.blockPopups}
              onChange={(event) => void applyPatch({ blockPopups: event.target.checked })}
            />
          </label>
        </div>
      </section>

      <section className="mc-settings__section">
        <header className="mc-settings__sectionhead">
          <h2>{translate("browserSettings.generalTitle")}</h2>
          <p>{translate("browserSettings.generalDesc")}</p>
        </header>

        <div className="mc-settings__row">
          <div>
            <strong>{translate("browserSettings.searchEngine")}</strong>
            <span>{translate("browserSettings.searchEngineDesc")}</span>
          </div>
          <CustomSelect
            value={settings.searchEngine}
            ariaLabel={translate("browserSettings.searchEngine")}
            options={[
              { value: "google", label: "Google" },
              { value: "bing", label: "Bing" },
              { value: "duckduckgo", label: "DuckDuckGo" },
              { value: "baidu", label: translate("browserSettings.baidu") },
            ]}
            onChange={(value) => void applyPatch({
              searchEngine: value as BrowserSettingsData["searchEngine"],
            })}
          />
        </div>

        <div className="mc-settings__row">
          <div>
            <strong>{translate("browserSettings.homeUrl")}</strong>
            <span>{translate("browserSettings.homeUrlDesc")}</span>
          </div>
          <div className="mc-browser-settings__home-actions">
            <input
              type="text"
              value={homeDraft}
              aria-label={translate("browserSettings.homeUrl")}
              onChange={(event) => setHomeDraft(event.target.value)}
              onBlur={() => {
                if (homeDraft.trim() && homeDraft !== settings.homeUrl) {
                  void applyPatch({ homeUrl: homeDraft });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void applyPatch({ homeUrl: homeDraft });
                }
              }}
            />
            {onOpenBrowser && (
              <button
                type="button"
                className="btn-quiet"
                disabled={!homeDraft.trim()}
                onClick={() => {
                  const url = normalizeBrowserAddress(homeDraft, settings.searchEngine);
                  if (url) onOpenBrowser(url);
                }}
              >
                <LuGlobe size={13} /> {translate("browserSettings.open")}
              </button>
            )}
          </div>
        </div>

        <div className="mc-settings__row">
          <div>
            <strong>{translate("browserSettings.uaMode")}</strong>
            <span>{translate("browserSettings.uaModeDesc")}</span>
          </div>
          <CustomSelect
            value={settings.userAgentMode}
            ariaLabel={translate("browserSettings.uaMode")}
            options={[
              { value: "default", label: translate("browserSettings.uaDefault") },
              { value: "desktop_chrome", label: translate("browserSettings.uaChrome") },
            ]}
            onChange={(value) => void applyPatch({
              userAgentMode: value as BrowserSettingsData["userAgentMode"],
            })}
          />
        </div>
      </section>

      <section className="mc-settings__section">
        <header className="mc-settings__sectionhead">
          <h2>{translate("browserSettings.cookiesTitle")}</h2>
          <p>{translate("browserSettings.cookiesSummary", { count: cookies.count, domains: cookies.domains.length })}</p>
        </header>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "10px" }}>
          <button
            type="button"
            className="btn-quiet"
            disabled={loadingCookies}
            onClick={() => void refreshCookies()}
          >
            <LuRefreshCw size={13} /> {translate("browserSettings.refreshStats")}
          </button>
          <button
            type="button"
            className="btn-quiet"
            disabled={loadingCookies || cookies.count === 0}
            onClick={() => void handleClearCookies()}
          >
            <LuCookie size={13} /> {translate("browserSettings.clearAllCookies")}
          </button>
          <button
            type="button"
            className="btn-quiet"
            disabled={loadingCookies}
            onClick={() => void handleClearStorage()}
          >
            <LuTrash2 size={13} /> {translate("browserSettings.clearAllData")}
          </button>
        </div>

        {statusMessage && <p className="muted-note">{statusMessage}</p>}

        {cookies.domains.length > 0 && (
          <ul className="mc-approval-rules">
            {cookies.domains.slice(0, 20).map((item) => (
              <li key={item.domain}>
                <div>
                  <strong>{item.domain}</strong>
                  <span>{translate("browserSettings.cookieCount", { count: item.count })}</span>
                </div>
                <button
                  type="button"
                  className="btn-quiet"
                  disabled={loadingCookies}
                  onClick={() => void handleClearCookies(item.domain)}
                >
                  {translate("browserSettings.clear")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
