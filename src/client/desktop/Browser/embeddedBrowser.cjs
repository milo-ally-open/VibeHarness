const { WebContentsView, session } = require("electron");
const { clampBrowserPageZoom, computeEmbeddedBrowserViewBounds } = require("./browserBounds.cjs");

const PERSISTENT_PARTITION = "persist:vibeharness-embedded-browser";
const EPHEMERAL_PARTITION = "vibeharness-embedded-browser-ephemeral";
const DESKTOP_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function searchUrlForEngine(query, engine) {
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

function normalizeBrowserAddress(raw, searchEngine = "google") {
  const trimmed = String(raw || "").trim();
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

function createEmbeddedBrowserController({
  getWindow,
  openExternal,
  getSettings,
  getInitialUrl,
  onUrlChange,
  onZoomChange,
  isActive = () => true,
}) {
  let view = null;
  let activePartition = PERSISTENT_PARTITION;
  let attachedWindow = null;
  let detachWindowListeners = null;
  let defaultUserAgent = "";
  let visible = false;
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let lastAppliedVisible = null;
  let lastAppliedBounds = null;
  let lastEmittedState = null;
  let resizeSyncTimer = null;
  let restoreNavigateTimer = null;
  let restoredAttempted = false;
  let lastPersistedUrl = "";
  let pageZoom = clampBrowserPageZoom(readSettings().pageZoom);
  let state = {
    url: "",
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: "",
    zoomFactor: pageZoom,
  };

  function persistUrl(url) {
    if (typeof onUrlChange !== "function") return;
    if (typeof url === "string" && /^https?:\/\//i.test(url) && url !== lastPersistedUrl) {
      lastPersistedUrl = url;
      onUrlChange(url);
    }
  }

  function readSettings() {
    if (typeof getSettings === "function") {
      try {
        return getSettings() || {};
      } catch {
        // Ignore settings read errors
      }
    }
    return {};
  }

  function targetPartition() {
    return readSettings().persistCookiesAndStorage === false
      ? EPHEMERAL_PARTITION
      : PERSISTENT_PARTITION;
  }

  function getBrowserSession() {
    return session.fromPartition(targetPartition());
  }

  function emitState() {
    if (!isActive()) return;
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    const prev = lastEmittedState;
    if (
      prev
      && prev.url === state.url
      && prev.title === state.title
      && prev.loading === state.loading
      && prev.canGoBack === state.canGoBack
      && prev.canGoForward === state.canGoForward
      && prev.error === state.error
      && prev.zoomFactor === state.zoomFactor
    ) {
      return;
    }
    const snapshot = { ...state };
    lastEmittedState = snapshot;
    win.webContents.send("vibeharness:browser-state", snapshot);
  }

  function updateFromWebContents() {
    if (!view || view.webContents.isDestroyed()) return;
    const wc = view.webContents;
    const currentUrl = wc.getURL();
    state = {
      ...state,
      url: currentUrl === "about:blank" ? "" : currentUrl,
      title: wc.getTitle() || state.title,
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
    };
    persistUrl(state.url);
    emitState();
  }

  function applyUserAgentToWebContents(wc) {
    if (!wc || wc.isDestroyed()) return;
    if (!defaultUserAgent) {
      defaultUserAgent = wc.getUserAgent();
    }
    const mode = readSettings().userAgentMode;
    wc.setUserAgent(mode === "desktop_chrome" ? DESKTOP_CHROME_UA : defaultUserAgent);
  }

  function disposeViewOnly() {
    if (resizeSyncTimer) {
      clearTimeout(resizeSyncTimer);
      resizeSyncTimer = null;
    }
    if (restoreNavigateTimer) {
      clearImmediate(restoreNavigateTimer);
      restoreNavigateTimer = null;
    }
    if (detachWindowListeners) {
      try {
        detachWindowListeners();
      } catch {}
      detachWindowListeners = null;
    }
    if (!view) return;
    try {
      attachedWindow?.contentView?.removeChildView(view);
    } catch {}
    try {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    } catch {}
    view = null;
    attachedWindow = null;
    lastAppliedVisible = null;
    lastAppliedBounds = null;
  }

  function applyPageZoom(wc) {
    if (!wc || wc.isDestroyed()) return;
    if (typeof wc.setZoomFactor === "function") {
      try {
        wc.setZoomFactor(pageZoom);
      } catch {}
    }
  }

  function ensureView() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return null;
    const desiredPartition = targetPartition();
    if (view && activePartition !== desiredPartition) {
      disposeViewOnly();
    }
    if (!view || view.webContents.isDestroyed()) {
      activePartition = desiredPartition;
      view = new WebContentsView({
        webPreferences: {
          backgroundThrottling: true,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          partition: desiredPartition,
        },
      });
      if (typeof view.setBackgroundColor === "function") {
        try {
          // Keep the embedded Chromium view opaque so Windows DWM composites it on the fast overlay path.
          view.setBackgroundColor("#111315");
        } catch {}
      }
      const wc = view.webContents;
      applyUserAgentToWebContents(wc);
      applyPageZoom(wc);
      wc.setWindowOpenHandler(({ url }) => {
        if (!readSettings().blockPopups && /^https?:\/\//i.test(url)) {
          void navigate(url);
        }
        return { action: "deny" };
      });
      wc.on("dom-ready", () => {
        applyPageZoom(wc);
      });
      wc.on("did-start-loading", () => {
        state = { ...state, loading: true, error: "" };
        syncBounds();
        emitState();
      });
      wc.on("did-stop-loading", () => {
        applyPageZoom(wc);
        updateFromWebContents();
        syncBounds();
      });
      wc.on("did-navigate", () => {
        applyPageZoom(wc);
        updateFromWebContents();
        syncBounds();
      });
      wc.on("did-navigate-in-page", () => {
        updateFromWebContents();
        syncBounds();
      });
      wc.on("page-title-updated", (_event, title) => {
        state = { ...state, title };
        emitState();
      });
      wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
        if (errorCode === -3) return; // ERR_ABORTED
        state = {
          ...state,
          loading: false,
          url: validatedURL || state.url,
          error: errorDescription || `Failed to load (${errorCode})`,
        };
        emitState();
      });
    }
    if (attachedWindow !== win) {
      if (detachWindowListeners) {
        try {
          detachWindowListeners();
        } catch {}
        detachWindowListeners = null;
      }
      try {
        attachedWindow?.contentView?.removeChildView(view);
      } catch {}
      win.contentView.addChildView(view);
      attachedWindow = win;
      lastAppliedVisible = null;
      lastAppliedBounds = null;
      const handleHostViewportChange = () => {
        if (resizeSyncTimer) clearTimeout(resizeSyncTimer);
        resizeSyncTimer = setTimeout(() => {
          resizeSyncTimer = null;
          syncBounds();
        }, 32);
      };
      win.on("resize", handleHostViewportChange);
      win.webContents?.on?.("zoom-changed", handleHostViewportChange);
      detachWindowListeners = () => {
        if (resizeSyncTimer) {
          clearTimeout(resizeSyncTimer);
          resizeSyncTimer = null;
        }
        if (!win.isDestroyed()) {
          win.removeListener?.("resize", handleHostViewportChange);
          win.webContents?.removeListener?.("zoom-changed", handleHostViewportChange);
        }
      };
    }
    return view;
  }

  function syncBounds() {
    if (!view || view.webContents.isDestroyed()) return;
    const zoom = attachedWindow && !attachedWindow.isDestroyed()
      && typeof attachedWindow.webContents?.getZoomFactor === "function"
      ? attachedWindow.webContents.getZoomFactor()
      : 1;
    const contentSize = attachedWindow && !attachedWindow.isDestroyed()
      && typeof attachedWindow.getContentSize === "function"
      ? attachedWindow.getContentSize()
      : null;
    const nextRect = isActive() && visible && Boolean(state.url || state.loading)
      ? computeEmbeddedBrowserViewBounds(bounds, zoom, contentSize)
      : null;
    const active = Boolean(nextRect);

    if (!active || !nextRect) {
      if (lastAppliedVisible !== false) {
        view.setVisible(false);
        lastAppliedVisible = false;
        view.webContents.setBackgroundThrottling?.(true);
      }
      lastAppliedBounds = null;
      return;
    }
    const unchanged = lastAppliedBounds
      && lastAppliedBounds.x === nextRect.x
      && lastAppliedBounds.y === nextRect.y
      && lastAppliedBounds.width === nextRect.width
      && lastAppliedBounds.height === nextRect.height;
    if (!unchanged) {
      view.setBounds(nextRect);
      lastAppliedBounds = nextRect;
    }
    // Restore geometry before revealing the native surface on Windows.
    if (lastAppliedVisible !== true) {
      view.webContents.setBackgroundThrottling?.(false);
      view.setVisible(true);
      lastAppliedVisible = true;
    }
  }

  async function navigate(raw) {
    const target = normalizeBrowserAddress(raw, readSettings().searchEngine || "google");
    if (!target) return { ...state };
    if (restoreNavigateTimer) {
      clearImmediate(restoreNavigateTimer);
      restoreNavigateTimer = null;
    }
    restoredAttempted = true;
    const instance = ensureView();
    if (!instance) return { ...state };
    applyUserAgentToWebContents(instance.webContents);
    state = { ...state, url: target, error: "" };
    persistUrl(target);
    syncBounds();
    emitState();
    try {
      await instance.webContents.loadURL(target);
    } catch {}
    updateFromWebContents();
    return { ...state };
  }

  async function openInEmbedded(raw) {
    revealForAgent();
    return navigate(raw);
  }

  async function home() {
    const homeUrl = readSettings().homeUrl || "https://www.google.com";
    return navigate(homeUrl);
  }

  function setBounds(next) {
    visible = Boolean(next?.visible);
    if (typeof next?.x === "number" && typeof next?.y === "number"
      && typeof next?.width === "number" && typeof next?.height === "number") {
      bounds = { x: next.x, y: next.y, width: next.width, height: next.height };
    }
    if (visible && !view && !restoredAttempted && !state.loading) {
      restoredAttempted = true;
      const restoreUrl = state.url || (typeof getInitialUrl === "function" ? getInitialUrl() : "");
      if (restoreUrl && /^https?:\/\//i.test(restoreUrl)) {
        if (restoreNavigateTimer) clearImmediate(restoreNavigateTimer);
        restoreNavigateTimer = setImmediate(() => {
          restoreNavigateTimer = null;
          if (visible && !view) void navigate(restoreUrl);
        });
        return { ...state };
      }
    }
    if (visible && (state.url || state.loading)) {
      ensureView();
    }
    syncBounds();
    return { ...state };
  }

  function back() {
    if (view && !view.webContents.isDestroyed() && view.webContents.navigationHistory.canGoBack()) {
      view.webContents.navigationHistory.goBack();
    }
    return { ...state };
  }

  function forward() {
    if (view && !view.webContents.isDestroyed() && view.webContents.navigationHistory.canGoForward()) {
      view.webContents.navigationHistory.goForward();
    }
    return { ...state };
  }

  function reload() {
    if (view && !view.webContents.isDestroyed()) {
      if (view.webContents.isLoading()) view.webContents.stop();
      else view.webContents.reload();
    }
    return { ...state };
  }

  function getState() {
    if (!state.url && !restoredAttempted && typeof getInitialUrl === "function") {
      const initialUrl = getInitialUrl();
      if (initialUrl) return { ...state, url: initialUrl };
    }
    return { ...state };
  }

  function setZoom(nextZoom) {
    pageZoom = clampBrowserPageZoom(nextZoom);
    state = { ...state, zoomFactor: pageZoom };
    if (typeof onZoomChange === "function") {
      try {
        onZoomChange(pageZoom);
      } catch {}
    }
    if (view && !view.webContents.isDestroyed()) {
      applyPageZoom(view.webContents);
    }
    emitState();
    return { ...state };
  }

  function getAgentWebContents() {
    const instance = ensureView();
    if (!instance || instance.webContents.isDestroyed()) return null;
    if (typeof instance.webContents.setBackgroundThrottling === "function") {
      instance.webContents.setBackgroundThrottling(false);
    }
    return instance.webContents;
  }

  function revealForAgent() {
    const instance = ensureView();
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send("vibeharness:browser-agent-open", { ...state });
    }
    if (instance) {
      updateFromWebContents();
      syncBounds();
    }
  }

  function openInExternal(raw) {
    const target = normalizeBrowserAddress(
      raw || state.url,
      readSettings().searchEngine || "google",
    );
    if (target && /^https?:\/\//i.test(target)) {
      void openExternal(target);
    }
  }

  async function listCookies(filter) {
    const ses = getBrowserSession();
    const cookies = await ses.cookies.get(filter || {});
    const domainCounts = new Map();
    for (const cookie of cookies) {
      const domain = String(cookie.domain || "").replace(/^\./, "") || "(unknown)";
      domainCounts.set(domain, (domainCounts.get(domain) || 0) + 1);
    }
    const domains = [...domainCounts.entries()]
      .map(([domain, count]) => ({ domain, count }))
      .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));
    return {
      count: cookies.length,
      domains,
    };
  }

  async function clearCookies(domain) {
    const ses = getBrowserSession();
    if (typeof domain === "string" && domain.trim()) {
      const normalized = domain.trim().replace(/^\./, "").toLowerCase();
      const cookies = await ses.cookies.get({});
      await Promise.all(
        cookies
          .filter((cookie) => String(cookie.domain || "").replace(/^\./, "").toLowerCase() === normalized)
          .map((cookie) => {
            const scheme = cookie.secure ? "https" : "http";
            const host = String(cookie.domain || "").replace(/^\./, "");
            const cookiePath = cookie.path || "/";
            return ses.cookies.remove(`${scheme}://${host}${cookiePath}`, cookie.name).catch(() => undefined);
          }),
      );
    } else {
      await ses.clearStorageData({ storages: ["cookies"] });
    }
    return listCookies();
  }

  async function clearStorage() {
    const ses = getBrowserSession();
    await ses.clearStorageData();
    await ses.clearCache();
    return listCookies();
  }

  function applySettingsChange() {
    pageZoom = clampBrowserPageZoom(readSettings().pageZoom);
    state = { ...state, zoomFactor: pageZoom };
    if (view && !view.webContents.isDestroyed()) {
      if (activePartition !== targetPartition()) {
        const currentUrl = state.url;
        disposeViewOnly();
        if (currentUrl) void navigate(currentUrl);
      } else {
        applyUserAgentToWebContents(view.webContents);
        applyPageZoom(view.webContents);
      }
    }
    emitState();
  }

  function dispose() {
    disposeViewOnly();
  }

  return {
    navigate,
    openInEmbedded,
    home,
    setBounds,
    setZoom,
    back,
    forward,
    reload,
    getState,
    getAgentWebContents,
    revealForAgent,
    openInExternal,
    listCookies,
    clearCookies,
    clearStorage,
    applySettingsChange,
    dispose,
  };
}

module.exports = {
  clampBrowserPageZoom,
  computeEmbeddedBrowserViewBounds,
  createEmbeddedBrowserController,
  normalizeBrowserAddress,
};
