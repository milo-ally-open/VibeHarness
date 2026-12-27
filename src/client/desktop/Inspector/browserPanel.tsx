import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  LuZoomIn,
  LuZoomOut,
} from "react-icons/lu";
import { displayBrowserAddress, normalizeBrowserAddress, type BrowserSearchEngine } from "../Browser/browserAddress.js";
import { translate } from "../I18n/i18n.js";
import { readBrowserLastUrl, writeBrowserLastUrl } from "../Renderer/uiStateStorage.js";
import "./browserPanel.css";

type EmbeddedBrowserState = {
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error: string;
  readonly zoomFactor?: number;
};

const EMPTY_STATE: EmbeddedBrowserState = {
  url: "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: "",
  zoomFactor: 1,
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
  const lastBoundsRef = useRef<{ x: number; y: number; width: number; height: number; visible: boolean } | null>(null);
  const suspendedRef = useRef(suspended);
  const modalBlockedRef = useRef(false);
  const hasActivePageRef = useRef(false);
  const lastUrlRef = useRef(readBrowserLastUrl());
  const [browserState, setBrowserState] = useState<EmbeddedBrowserState>(() => {
    const savedUrl = readBrowserLastUrl();
    return savedUrl ? { ...EMPTY_STATE, url: savedUrl } : EMPTY_STATE;
  });
  const [addressDraft, setAddressDraft] = useState(() => displayBrowserAddress(readBrowserLastUrl()));
  const [restoring, setRestoring] = useState(() =>
    typeof window !== "undefined" && Boolean(window.vibeHarness?.browser),
  );
  const [searchEngine, setSearchEngine] = useState<BrowserSearchEngine>("google");
  const desktopBrowser = typeof window !== "undefined" ? window.vibeHarness?.browser : undefined;
  suspendedRef.current = suspended;
  hasActivePageRef.current = Boolean(browserState.url || browserState.loading);
  const zoomFactor = typeof browserState.zoomFactor === "number" && Number.isFinite(browserState.zoomFactor)
    ? browserState.zoomFactor
    : 1;

  useEffect(() => {
    if (!desktopBrowser?.getSettings) return;
    void desktopBrowser.getSettings().then((settings) => {
      if (settings?.searchEngine) setSearchEngine(settings.searchEngine);
    }).catch(() => undefined);
  }, [desktopBrowser]);

  useEffect(() => {
    if (!suspended && !browserState.url && !pendingNavigation) {
      addressInputRef.current?.focus();
    }
  }, [suspended]);

  useEffect(() => {
    if (!desktopBrowser) {
      const savedUrl = readBrowserLastUrl();
      if (savedUrl) {
        lastUrlRef.current = savedUrl;
        setAddressDraft((current) => current || displayBrowserAddress(savedUrl));
        setBrowserState((current) => current.url ? current : { ...current, url: savedUrl });
      }
      return;
    }
    const syncState = (next: EmbeddedBrowserState) => {
      setBrowserState(next);
      setRestoring(false);
      if (next.url && next.url !== lastUrlRef.current) {
        lastUrlRef.current = next.url;
        setAddressDraft(displayBrowserAddress(next.url));
        writeBrowserLastUrl(next.url);
      }
    };
    void desktopBrowser.getState().then(syncState).catch(() => {
      setRestoring(false);
    });
    return desktopBrowser.onStateChange(syncState);
  }, [desktopBrowser]);

  useEffect(() => {
    if (!pendingNavigation || pendingNavigation.id === lastNavIdRef.current) return;
    lastNavIdRef.current = pendingNavigation.id;
    const normalized = normalizeBrowserAddress(pendingNavigation.url, searchEngine);
    if (!normalized) return;
    setAddressDraft(displayBrowserAddress(normalized));
    if (desktopBrowser) {
      void desktopBrowser.navigate(normalized);
    } else {
      setBrowserState((current) => ({
        ...current,
        url: normalized,
        error: translate("browser.bridgeUnavailable"),
      }));
    }
  }, [desktopBrowser, pendingNavigation]);

  const syncScheduledRef = useRef<(() => void) | null>(null);

  // WebContentsView is a native surface above the renderer. Hide it whenever
  // a renderer dialog needs to appear, including dialogs owned by other views.
  useLayoutEffect(() => {
    if (!desktopBrowser) return;
    // Ordinary composer popovers, including context usage, must never change
    // the native browser's visibility.
    const selector = '[aria-modal="true"], dialog[open]';
    const syncModal = () => {
      const blocked = Array.from(document.querySelectorAll<HTMLElement>(selector)).some((element) => {
        return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
      });
      if (blocked === modalBlockedRef.current) return;
      modalBlockedRef.current = blocked;
      if (blocked) {
        lastBoundsRef.current = { x: 0, y: 0, width: 0, height: 0, visible: false };
        void desktopBrowser.setBounds(lastBoundsRef.current).catch(() => undefined);
      } else {
        syncScheduledRef.current?.();
      }
    };
    syncModal();
    const observer = new MutationObserver((records) => {
      const relevant = records.some((record) => record.type === "attributes"
        || [...record.addedNodes, ...record.removedNodes].some((node) =>
          node instanceof Element && (node.matches(selector) || Boolean(node.querySelector(selector)))));
      if (relevant) syncModal();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["aria-modal", "open", "hidden", "role"] });
    window.addEventListener("resize", syncModal);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncModal);
      modalBlockedRef.current = false;
    };
  }, [desktopBrowser]);

  useEffect(() => {
    if (!desktopBrowser) return;
    let rafId = 0;
    let resizeSettleTimer: number | null = null;

    const pushBounds = () => {
      rafId = 0;
      if (resizeSettleTimer !== null) {
        window.clearTimeout(resizeSettleTimer);
        resizeSettleTimer = null;
      }
      const element = viewportRef.current;
      const rect = element && !suspendedRef.current && !modalBlockedRef.current ? element.getBoundingClientRect() : null;
      const next = !rect || suspendedRef.current || modalBlockedRef.current
        ? { x: 0, y: 0, width: 0, height: 0, visible: false }
        : {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            visible: rect.width > 10 && rect.height > 10 && hasActivePageRef.current,
          };
      const prev = lastBoundsRef.current;
      if (
        prev
        && prev.x === next.x
        && prev.y === next.y
        && prev.width === next.width
        && prev.height === next.height
        && prev.visible === next.visible
      ) {
        return;
      }
      lastBoundsRef.current = next;
      void desktopBrowser.setBounds(next).catch(() => undefined);
    };

    const scheduleSync = () => {
      const prev = lastBoundsRef.current;
      const currentlySuspended = suspendedRef.current || modalBlockedRef.current || !hasActivePageRef.current;
      if (prev && prev.visible && !currentlySuspended) {
        // Coalesce continuous splitter drags / window resizes instead of sending 60Hz setBounds IPC.
        if (resizeSettleTimer !== null) window.clearTimeout(resizeSettleTimer);
        resizeSettleTimer = window.setTimeout(pushBounds, 48);
        return;
      }
      if (rafId) return;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(pushBounds);
      } else {
        pushBounds();
      }
    };
    syncScheduledRef.current = scheduleSync;

    scheduleSync();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(scheduleSync) : null;
    const columnsContainer = viewportRef.current?.closest(".mc-columns");
    if (observer && viewportRef.current) observer.observe(viewportRef.current);
    if (observer && columnsContainer) observer.observe(columnsContainer);
    window.addEventListener("resize", scheduleSync);
    return () => {
      syncScheduledRef.current = null;
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      if (resizeSettleTimer !== null) window.clearTimeout(resizeSettleTimer);
      observer?.disconnect();
      window.removeEventListener("resize", scheduleSync);
      lastBoundsRef.current = null;
      void desktopBrowser.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
    };
  }, [desktopBrowser]);

  useEffect(() => {
    syncScheduledRef.current?.();
  }, [suspended, browserState.url, browserState.loading]);

  function changeZoom(nextZoom: number) {
    const clamped = Number(Math.min(1.5, Math.max(0.5, nextZoom)).toFixed(2));
    setBrowserState((current) => ({ ...current, zoomFactor: clamped }));
    if (desktopBrowser?.setZoom) {
      void desktopBrowser.setZoom(clamped).catch(() => undefined);
    }
  }

  function submitAddress(event: React.FormEvent) {
    event.preventDefault();
    const target = normalizeBrowserAddress(addressDraft, searchEngine);
    if (!target) return;
    setAddressDraft(displayBrowserAddress(target));
    if (desktopBrowser) {
      void desktopBrowser.navigate(target);
    } else {
      setBrowserState((current) => ({
        ...current,
        url: target,
        error: translate("browser.bridgeUnavailable"),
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
            aria-label={translate("browser.back")}
            title={translate("browser.back")}
            disabled={!browserState.canGoBack}
            onClick={() => void desktopBrowser?.back()}
          >
            <LuArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="mc-browser__btn"
            aria-label={translate("browser.forward")}
            title={translate("browser.forward")}
            disabled={!browserState.canGoForward}
            onClick={() => void desktopBrowser?.forward()}
          >
            <LuArrowRight size={14} />
          </button>
          <button
            type="button"
            className="mc-browser__btn"
            aria-label={translate(browserState.loading ? "browser.stop" : "browser.reload")}
            title={translate(browserState.loading ? "browser.stop" : "browser.reload")}
            disabled={!browserState.url && !browserState.loading}
            onClick={() => void desktopBrowser?.reload()}
          >
            {browserState.loading ? <LuX size={14} /> : <LuRefreshCw size={14} />}
          </button>
          <button
            type="button"
            className="mc-browser__btn"
            aria-label={translate("browser.home")}
            title={translate("browser.home")}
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
            placeholder={translate("inspector.addressPlaceholder")}
            aria-label={translate("browser.addressLabel")}
            onChange={(event) => setAddressDraft(event.target.value)}
          />
        </form>

        {desktopBrowser && (
          <div className="mc-browser__zoom">
            <button
              type="button"
              className="mc-browser__btn"
              aria-label={translate("browser.zoomOut")}
              title={translate("browser.zoomOut")}
              disabled={zoomFactor <= 0.5}
              onClick={() => changeZoom(zoomFactor - 0.1)}
            >
              <LuZoomOut size={13} />
            </button>
            <button
              type="button"
              className="mc-browser__zoompct"
              aria-label={translate("browser.zoomReset")}
              title={translate("browser.zoomReset")}
              onClick={() => changeZoom(1)}
            >
              {Math.round(zoomFactor * 100)}%
            </button>
            <button
              type="button"
              className="mc-browser__btn"
              aria-label={translate("browser.zoomIn")}
              title={translate("browser.zoomIn")}
              disabled={zoomFactor >= 1.5}
              onClick={() => changeZoom(zoomFactor + 0.1)}
            >
              <LuZoomIn size={13} />
            </button>
          </div>
        )}

        <button
          type="button"
          className="mc-browser__btn"
          aria-label={translate("browser.openExternal")}
          title={translate("browser.openExternal")}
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
            aria-label={translate("browser.settings")}
            title={translate("browser.settings")}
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
        ) : !browserState.url && !browserState.loading && !restoring && (
          <div className="mc-browser__empty">
            <LuGlobe size={28} aria-hidden="true" />
            <strong>{translate("browser.emptyTitle")}</strong>
            <span>{translate("browser.emptyHint")}</span>
          </div>
        )}
      </div>
    </div>
  );
}
