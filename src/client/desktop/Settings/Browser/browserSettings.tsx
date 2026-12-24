import { useEffect, useState } from "react";
import { LuCookie, LuGlobe, LuRefreshCw, LuTrash2 } from "react-icons/lu";
import { CustomSelect } from "../customSelect.js";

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
  const desktopBrowser = window.vibeHarness?.browser;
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
      setStatusMessage("浏览器配置已保存");
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "保存失败");
    }
  }

  async function handleClearCookies(domain?: string) {
    if (!desktopBrowser?.clearCookies) return;
    setLoadingCookies(true);
    try {
      const next = await desktopBrowser.clearCookies(domain);
      setCookies(next);
      setStatusMessage(domain ? `已清除 ${domain} 的 Cookie` : "已清除全部 Cookie");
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
      setStatusMessage("已清除全部 Cookie、本地存储与 HTTP 缓存");
    } finally {
      setLoadingCookies(false);
    }
  }

  return (
    <div className="mc-settings__inner">
      <section className="mc-settings__section">
        <header className="mc-settings__sectionhead">
          <h2>内置浏览器行为</h2>
          <p>配置链接跳转、OAuth 登录与桌面端 Mini 浏览器的默认工作方式。</p>
        </header>

        <div className="mc-settings__row">
          <div>
            <strong>应用内链接使用内置浏览器打开</strong>
            <span>点击对话中的网页链接、预览链接或工具链接时，直接在右侧内置浏览器标签页打开。</span>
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
            <strong>OAuth 登录使用内置浏览器</strong>
            <span>账号授权与登录跳转优先在内置浏览器中完成，共享持久化会话与 Cookie。</span>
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
            <strong>持久化 Cookie 与站点数据</strong>
            <span>重启应用后保留登录态、Cookie、LocalStorage 与缓存；关闭则使用临时无痕分区。</span>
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
            <strong>拦截页内新窗口弹窗</strong>
            <span>关闭时，网页内的新标签/弹窗链接会在当前内置浏览器中直接跳转打开。</span>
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
          <h2>常规与兼容性</h2>
          <p>自定义默认搜索引擎、主页与浏览器身份标识。</p>
        </header>

        <div className="mc-settings__row">
          <div>
            <strong>默认搜索引擎</strong>
            <span>在地址栏输入非网址关键词时使用的搜索引擎。</span>
          </div>
          <CustomSelect
            value={settings.searchEngine}
            ariaLabel="默认搜索引擎"
            options={[
              { value: "google", label: "Google" },
              { value: "bing", label: "Bing" },
              { value: "duckduckgo", label: "DuckDuckGo" },
              { value: "baidu", label: "百度" },
            ]}
            onChange={(value) => void applyPatch({
              searchEngine: value as BrowserSettingsData["searchEngine"],
            })}
          />
        </div>

        <div className="mc-settings__row">
          <div>
            <strong>主页地址</strong>
            <span>点击浏览器工具栏主页按钮时打开的页面。</span>
          </div>
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <input
              type="text"
              value={homeDraft}
              aria-label="主页地址"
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
              style={{
                width: "220px",
                padding: "6px 10px",
                borderRadius: "8px",
                border: "1px solid var(--border)",
                background: "var(--surface-2)",
                color: "var(--text)",
                fontSize: "12.5px",
              }}
            />
            {onOpenBrowser && (
              <button
                type="button"
                className="btn-quiet"
                onClick={() => onOpenBrowser(settings.homeUrl)}
              >
                <LuGlobe size={13} /> 打开
              </button>
            )}
          </div>
        </div>

        <div className="mc-settings__row">
          <div>
            <strong>User-Agent 兼容模式</strong>
            <span>部分站点会拦截内置标识，切换为桌面 Chrome 模式可提高兼容性。</span>
          </div>
          <CustomSelect
            value={settings.userAgentMode}
            ariaLabel="User-Agent 模式"
            options={[
              { value: "default", label: "默认" },
              { value: "desktop_chrome", label: "桌面 Chrome 兼容" },
            ]}
            onChange={(value) => void applyPatch({
              userAgentMode: value as BrowserSettingsData["userAgentMode"],
            })}
          />
        </div>
      </section>

      <section className="mc-settings__section">
        <header className="mc-settings__sectionhead">
          <h2>Cookie 与存储管理</h2>
          <p>当前分区已保存 {cookies.count} 条 Cookie（{cookies.domains.length} 个站点）。</p>
        </header>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "10px" }}>
          <button
            type="button"
            className="btn-quiet"
            disabled={loadingCookies}
            onClick={() => void refreshCookies()}
          >
            <LuRefreshCw size={13} /> 刷新统计
          </button>
          <button
            type="button"
            className="btn-quiet"
            disabled={loadingCookies || cookies.count === 0}
            onClick={() => void handleClearCookies()}
          >
            <LuCookie size={13} /> 清除全部 Cookie
          </button>
          <button
            type="button"
            className="btn-quiet"
            disabled={loadingCookies}
            onClick={() => void handleClearStorage()}
          >
            <LuTrash2 size={13} /> 清除全部浏览数据
          </button>
        </div>

        {statusMessage && <p className="muted-note">{statusMessage}</p>}

        {cookies.domains.length > 0 && (
          <ul className="mc-approval-rules">
            {cookies.domains.slice(0, 20).map((item) => (
              <li key={item.domain}>
                <div>
                  <strong>{item.domain}</strong>
                  <span>{item.count} 条 Cookie</span>
                </div>
                <button
                  type="button"
                  className="btn-quiet"
                  disabled={loadingCookies}
                  onClick={() => void handleClearCookies(item.domain)}
                >
                  清除
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
