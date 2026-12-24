const { WebContentsView } = require("electron");

function normalizeBrowserAddress(raw) {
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
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

function createEmbeddedBrowserController({ getWindow, openExternal }) {
  let view = null;
  let attachedWindow = null;
  let visible = false;
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let state = {
    url: "",
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: "",
  };

  function emitState() {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send("vibeharness:browser-state", { ...state });
    }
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
    emitState();
  }

  function ensureView() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return null;
    if (!view || view.webContents.isDestroyed()) {
      view = new WebContentsView({
        webPreferences: {
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          partition: "persist:vibeharness-embedded-browser",
        },
      });
      const wc = view.webContents;
      wc.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) {
          void navigate(url);
        }
        return { action: "deny" };
      });
      wc.on("did-start-loading", () => {
        state = { ...state, loading: true, error: "" };
        syncBounds();
        emitState();
      });
      wc.on("did-stop-loading", () => {
        updateFromWebContents();
        syncBounds();
      });
      wc.on("did-navigate", () => {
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
      try {
        attachedWindow?.contentView?.removeChildView(view);
      } catch {}
      win.contentView.addChildView(view);
      attachedWindow = win;
    }
    return view;
  }

  function syncBounds() {
    if (!view || view.webContents.isDestroyed()) return;
    const active = visible && bounds.width > 10 && bounds.height > 10 && Boolean(state.url || state.loading);
    view.setVisible(active);
    if (active) {
      view.setBounds({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      });
    }
  }

  async function navigate(raw) {
    const target = normalizeBrowserAddress(raw);
    if (!target) return { ...state };
    const instance = ensureView();
    if (!instance) return { ...state };
    state = { ...state, url: target, error: "" };
    syncBounds();
    emitState();
    try {
      await instance.webContents.loadURL(target);
    } catch {}
    updateFromWebContents();
    return { ...state };
  }

  function setBounds(next) {
    visible = Boolean(next?.visible);
    if (typeof next?.x === "number" && typeof next?.y === "number"
      && typeof next?.width === "number" && typeof next?.height === "number") {
      bounds = { x: next.x, y: next.y, width: next.width, height: next.height };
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
    return { ...state };
  }

  function getAgentWebContents() {
    const instance = ensureView();
    return instance && !instance.webContents.isDestroyed() ? instance.webContents : null;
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
    const target = normalizeBrowserAddress(raw || state.url);
    if (target && /^https?:\/\//i.test(target)) {
      void openExternal(target);
    }
  }

  function dispose() {
    if (view) {
      try {
        attachedWindow?.contentView?.removeChildView(view);
      } catch {}
      try {
        if (!view.webContents.isDestroyed()) view.webContents.close();
      } catch {}
      view = null;
      attachedWindow = null;
    }
  }

  return {
    navigate,
    setBounds,
    back,
    forward,
    reload,
    getState,
    getAgentWebContents,
    revealForAgent,
    openInExternal,
    dispose,
  };
}

module.exports = { createEmbeddedBrowserController, normalizeBrowserAddress };
