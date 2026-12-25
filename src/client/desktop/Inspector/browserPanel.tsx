import { useEffect, useRef, useState } from "react";
import {
  LuArrowLeft,
  LuArrowRight,
  LuExternalLink,
  LuGlobe,
  LuHouse,
  LuRefreshCw,
  LuSearch,
  LuSettings,
  LuX,
} from "react-icons/lu";
import { normalizeBrowserAddress, type BrowserSearchEngine } from "../Browser/browserAddress.js";
import { readBrowserLastUrl, writeBrowserLastUrl } from "../Renderer/uiStateStorage.js";
import "./browserPanel.css";

type EmbeddedBrowserState = {
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error: string;
};

const EMPTY_STATE: EmbeddedBrowserState = {
  url: "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: "",
};

export function BrowserPanel({
  pendingNavigation,
  suspended = false,
  onOpenSettings,
}: {
  readonly pendingNavigation?: { readonly id: number; readonly url: string } | null;
  readonly suspended?: boolean;
  readonly onOpenSettings?: () => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const lastNavIdRef = useRef<number>(0);
  const [browserState, setBrowserState] = useState<EmbeddedBrowserState>(EMPTY_STATE);
  const [addressDraft, setAddressDraft] = useState("");
  const [searchEngine, setSearchEngine] = useState<BrowserSearchEngine>("google");
  const desktopBrowser = window.vibeHarness?.browser;

  useEffect(() => {
    if (!desktopBrowser?.getSettings) return;
    void desktopBrowser.getSettings().then((settings) => {
      if (settings?.searchEngine) setSearchEngine(settings.searchEngine);
    }).catch(() => undefined);
  }, [desktopBrowser]);

  useEffect(() => {
    if (!browserState.url && !pendingNavigation) {
      addressInputRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (!desktopBrowser) {
      const savedUrl = readBrowserLastUrl();
      if (savedUrl) {
        setAddressDraft((current) => current || savedUrl);
      }
      return;
    }
    void desktopBrowser.getState().then((next) => {
      setBrowserState(next);
      if (next.url) {
        setAddressDraft(next.url);
        writeBrowserLastUrl(next.url);
      }
    }).catch(() => undefined);
    return desktopBrowser.onStateChange((next) => {
      setBrowserState(next);
      if (next.url) {
        setAddressDraft(next.url);
        writeBrowserLastUrl(next.url);
      }
    });
  }, [desktopBrowser]);

  useEffect(() => {
    if (!pendingNavigation || pendingNavigation.id === lastNavIdRef.current) return;
    lastNavIdRef.current = pendingNavigation.id;
    const normalized = normalizeBrowserAddress(pendingNavigation.url, searchEngine);
    if (!normalized) return;
    setAddressDraft(normalized);
    if (desktopBrowser) {
      void desktopBrowser.navigate(normalized);
    } else {
      setBrowserState((current) => ({
        ...current,
        url: normalized,
        error: "桌面端主进程尚未加载内置浏览器桥接，请重启 VibeHarness 应用以启用完整原生浏览器。",
      }));
    }
  }, [desktopBrowser, pendingNavigation]);

  useEffect(() => {
    if (!desktopBrowser) return;
    const syncBounds = () => {
      const element = viewportRef.current;
      if (!element || suspended) {
        void desktopBrowser.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false });
        return;
      }
      const rect = element.getBoundingClientRect();
      void desktopBrowser.setBounds({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        visible: rect.width > 10 && rect.height > 10 && Boolean(browserState.url || browserState.loading),
      });
    };
    syncBounds();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(syncBounds) : null;
    if (observer && viewportRef.current) observer.observe(viewportRef.current);
    window.addEventListener("resize", syncBounds);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncBounds);
      void desktopBrowser.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false });
    };
  }, [desktopBrowser, suspended, browserState.url, browserState.loading]);

  function submitAddress(event: React.FormEvent) {
    event.preventDefault();
    const target = normalizeBrowserAddress(addressDraft, searchEngine);
    if (!target) return;
    setAddressDraft(target);
    if (desktopBrowser) {
      void desktopBrowser.navigate(target);
    } else {
      setBrowserState((current) => ({
        ...current,
        url: target,
        error: "桌面端主进程尚未加载内置浏览器桥接，请重启 VibeHarness 应用以启用完整原生浏览器。",
      }));
    }
  }

  return (
    <div className="mc-browser">
      <div className="mc-browser__bar">
        <div className="mc-browser__nav">
          <button
            type="button"
            className="mc-browser__btn"
            aria-label="后退"
            title="后退"
            disabled={!browserState.canGoBack}
            onClick={() => void desktopBrowser?.back()}
          >
            <LuArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="mc-browser__btn"
            aria-label="前进"
            title="前进"
            disabled={!browserState.canGoForward}
            onClick={() => void desktopBrowser?.forward()}
          >
            <LuArrowRight size={14} />
          </button>
          <button
            type="button"
            className="mc-browser__btn"
            aria-label={browserState.loading ? "停止加载" : "刷新"}
            title={browserState.loading ? "停止加载" : "刷新"}
            disabled={!browserState.url && !browserState.loading}
            onClick={() => void desktopBrowser?.reload()}
          >
            {browserState.loading ? <LuX size={14} /> : <LuRefreshCw size={14} />}
          </button>
          <button
            type="button"
            className="mc-browser__btn"
            aria-label="主页"
            title="主页"
            onClick={() => void desktopBrowser?.home?.()}
          >
            <LuHouse size={14} />
          </button>
        </div>

        <form className="mc-browser__form" onSubmit={submitAddress}>
          <LuSearch className="mc-browser__searchicon" size={13} aria-hidden="true" />
          <input
            ref={addressInputRef}
            className="mc-browser__input"
            type="text"
            value={addressDraft}
            placeholder="Search or enter a URL"
            aria-label="浏览器地址栏"
            onChange={(event) => setAddressDraft(event.target.value)}
          />
        </form>

        <button
          type="button"
          className="mc-browser__btn"
          aria-label="在系统浏览器中打开"
          title="在系统浏览器中打开"
          disabled={!browserState.url}
          onClick={() => {
            if (desktopBrowser) void desktopBrowser.openExternal(browserState.url);
            else if (browserState.url) window.open(browserState.url, "_blank", "noopener,noreferrer");
          }}
        >
          <LuExternalLink size={14} />
        </button>
        {onOpenSettings && (
          <button
            type="button"
            className="mc-browser__btn"
            aria-label="浏览器设置"
            title="浏览器设置"
            onClick={onOpenSettings}
          >
            <LuSettings size={14} />
          </button>
        )}
      </div>

      {browserState.error && (
        <div className="mc-browser__error" role="status">
          {browserState.error}
        </div>
      )}

      <div className="mc-browser__viewport" ref={viewportRef}>
        {!desktopBrowser && browserState.url ? (
          <iframe
            src={browserState.url}
            title={browserState.url}
            style={{ width: "100%", height: "100%", border: 0, background: "#fff" }}
          />
        ) : !browserState.url && !browserState.loading && (
          <div className="mc-browser__empty">
            <LuGlobe size={28} aria-hidden="true" />
            <strong>内置浏览器</strong>
            <span>在上方输入网址（如 localhost:3000、github.com）或搜索关键词按 Enter 打开</span>
          </div>
        )}
      </div>
    </div>
  );
}
