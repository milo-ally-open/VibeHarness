/**
 * 跨平台桌面级 ComputerUse 控制桥（Electron 主进程）。
 *
 * 100% 平台无关核心：
 * - screenshot: 通过 Electron desktopCapturer 抓取主屏并缩放到 <= 1568px 宽（Windows/macOS/Linux 通用）。
 * - mouse / keyboard / windows: 委托给按平台懒加载的原生驱动（drivers/index.cjs）。
 * - Agent 专用桌面鼠标 + 状态胶囊：透明穿透悬浮窗随鼠标操作移动并播放点击波纹，截图前自动隐藏。
 */
const electron = require("electron");
const { createPlatformDriver } = require("./drivers/index.cjs");

const SCREENSHOT_MAX_WIDTH = 1568;
const SCREENSHOT_MAX_BASE64 = 3_000_000;

function createComputerHostController(options = {}) {
  const BrowserWindow = options.BrowserWindow || electron.BrowserWindow;
  const desktopCapturer = options.desktopCapturer || electron.desktopCapturer;
  const screen = options.screen || electron.screen;
  const globalShortcut = options.globalShortcut || electron.globalShortcut;
  const platform = options.platform || process.platform;
  const driver = options.executeNative
    ? {
        usesPhysicalCoords: platform === "win32",
        execute: options.executeNative,
        dispose() {},
      }
    : createPlatformDriver(platform, {
        ...(typeof options.getTempDir === "function" ? { getTempDir: options.getTempDir } : {}),
        ...(typeof options.tempDir === "string" ? { tempDir: options.tempDir } : {}),
      });

  let overlayWindow = null;
  let cursorWindow = null;
  let borderWindows = [];
  let overlayHideTimer = null;
  let lastFullScreenshot = null;
  let sessionActive = false;
  let sessionInterrupted = false;
  let escRegistered = false;

  function ensureCursorOverlay(logicalX, logicalY, clicking = false) {
    if (!BrowserWindow || !screen || options.disableOverlay) return;
    try {
      const x = Math.round(logicalX) + 1;
      const y = Math.round(logicalY) + 1;
      if (!cursorWindow || cursorWindow.isDestroyed()) {
        cursorWindow = new BrowserWindow({
          x,
          y,
          width: 120,
          height: 52,
          frame: false,
          transparent: true,
          alwaysOnTop: true,
          skipTaskbar: true,
          resizable: false,
          focusable: false,
          hasShadow: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        cursorWindow.setIgnoreMouseEvents(true);
        const cursorHtml = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden;">
          <style>
            @keyframes r { 0% { transform: scale(0.35); opacity: 0.9; } 100% { transform: scale(1.9); opacity: 0; } }
            .ring { position:absolute; left:-6px; top:-7px; width:20px; height:20px; border-radius:999px; border:2px solid #38bdf8; background:rgba(99,102,241,0.22); opacity:0; }
            .ring.active { animation: r 460ms ease-out; }
          </style>
          <div style="position:relative;display:inline-flex;align-items:flex-start;gap:4px;padding:0;">
            <div id="vh-ring" class="ring"></div>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style="filter:drop-shadow(0 3px 8px rgba(99,102,241,0.55));">
              <defs><linearGradient id="g" x1="3" y1="2" x2="20" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="55%" stop-color="#6366f1"/><stop offset="100%" stop-color="#8b5cf6"/></linearGradient></defs>
              <path d="M4.2 2.6L19.4 10.7C20.2 11.1 20.1 12.3 19.2 12.6L13.1 14.5L10.3 20.3C9.9 21.1 8.7 21.0 8.5 20.1L3.1 3.7C2.9 2.9 3.5 2.2 4.2 2.6Z" fill="url(#g)" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>
            </svg>
            <span style="margin-top:14px;margin-left:-4px;padding:1px 7px;border-radius:999px;background:rgba(15,23,42,0.88);border:1px solid rgba(129,140,248,0.55);color:#f8fafc;font-family:-apple-system,Segoe UI,sans-serif;font-size:10.5px;font-weight:600;">Agent</span>
          </div>
          <script>window.__pulse = () => { const el = document.getElementById('vh-ring'); if (!el) return; el.classList.remove('active'); void el.offsetWidth; el.classList.add('active'); };</script>
        </body></html>`;
        void cursorWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(cursorHtml)}`);
      } else {
        cursorWindow.setPosition(x, y);
        cursorWindow.showInactive();
      }
      if (clicking) {
        void cursorWindow.webContents.executeJavaScript("window.__pulse && window.__pulse()").catch(() => undefined);
      }
    } catch {
      // Best-effort visual indicator
    }
  }

  function showOverlay(statusText = "Agent 正在操作桌面", cursorPoint) {
    if (!BrowserWindow || !screen || options.disableOverlay) return;
    try {
      if (overlayHideTimer) {
        clearTimeout(overlayHideTimer);
        overlayHideTimer = null;
      }
      if (!overlayWindow || overlayWindow.isDestroyed()) {
        const display = screen.getPrimaryDisplay();
        const width = 260;
        const height = 36;
        const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
        const y = Math.round(display.workArea.y + 8);
        overlayWindow = new BrowserWindow({
          x,
          y,
          width,
          height,
          frame: false,
          transparent: true,
          alwaysOnTop: true,
          skipTaskbar: true,
          resizable: false,
          focusable: false,
          hasShadow: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        overlayWindow.setIgnoreMouseEvents(true);
        const html = `<!doctype html><html><body style="margin:0;background:transparent;display:flex;justify-content:center;align-items:center;font-family:-apple-system,Segoe UI,sans-serif;">
          <div style="display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;background:rgba(15,23,42,0.88);border:1px solid rgba(99,102,241,0.6);color:#f8fafc;font-size:12px;font-weight:600;box-shadow:0 4px 16px rgba(0,0,0,0.35);">
            <span style="width:7px;height:7px;border-radius:999px;background:#38bdf8;box-shadow:0 0 8px #38bdf8;"></span>
            <span id="vh-status">${statusText}</span>
          </div>
        </body></html>`;
        void overlayWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      } else {
        overlayWindow.showInactive();
      }
      // Single system-level Agent cursor is active during Computer Use; no duplicate cursorWindow overlay needed.
      if (!sessionActive) {
        overlayHideTimer = setTimeout(() => {
          hideOverlay();
        }, 6000);
      }
    } catch {
      // Overlay is best-effort
    }
  }

  function ensureBorderGlow() {
    if (!BrowserWindow || !screen || options.disableOverlay) return;
    try {
      const display = screen.getPrimaryDisplay();
      const bounds = display?.bounds || { x: 0, y: 0, width: 1920, height: 1080 };
      const t = 14;
      const rects = [
        { x: bounds.x, y: bounds.y, width: bounds.width, height: t, side: "top" },
        { x: bounds.x, y: bounds.y + bounds.height - t, width: bounds.width, height: t, side: "bottom" },
        { x: bounds.x, y: bounds.y + t, width: t, height: Math.max(1, bounds.height - t * 2), side: "left" },
        { x: bounds.x + bounds.width - t, y: bounds.y + t, width: t, height: Math.max(1, bounds.height - t * 2), side: "right" },
      ];
      if (borderWindows.length !== 4 || borderWindows.some((w) => !w || w.isDestroyed())) {
        for (const w of borderWindows) {
          if (w && !w.isDestroyed()) {
            try { w.close(); } catch {}
          }
        }
        borderWindows = rects.map((r) => {
          const win = new BrowserWindow({
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            frame: false,
            transparent: true,
            alwaysOnTop: true,
            skipTaskbar: true,
            resizable: false,
            focusable: false,
            hasShadow: false,
            webPreferences: {
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          });
          win.setIgnoreMouseEvents(true);
          const dir =
            r.side === "top" ? "to bottom" : r.side === "bottom" ? "to top" : r.side === "left" ? "to right" : "to left";
          const glowHtml = `<!doctype html><html><body style="margin:0;width:100vw;height:100vh;overflow:hidden;background:transparent;">
            <style>
              @keyframes vhGlow { 0%,100% { opacity: 0.45; } 50% { opacity: 0.95; } }
              .g { width:100%;height:100%;background:linear-gradient(${dir}, rgba(56,189,248,0.85), rgba(99,102,241,0.55) 45%, rgba(139,92,246,0) 100%);animation:vhGlow 2.2s ease-in-out infinite; }
            </style>
            <div class="g"></div>
          </body></html>`;
          void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(glowHtml)}`);
          return win;
        });
      } else {
        borderWindows.forEach((win, i) => {
          const r = rects[i];
          if (win && !win.isDestroyed() && r) {
            win.setBounds({ x: r.x, y: r.y, width: r.width, height: r.height });
            win.showInactive();
          }
        });
      }
    } catch {
      // Border glow is best-effort
    }
  }

  function hideBorderGlow() {
    for (const win of borderWindows) {
      if (win && !win.isDestroyed()) {
        try { win.hide(); } catch {}
      }
    }
  }

  function enterComputerUseSession() {
    sessionActive = true;
    sessionInterrupted = false;
    ensureBorderGlow();
    showOverlay("Agent 正在操控桌面 · 按 Esc 退出");
    if (globalShortcut && typeof globalShortcut.register === "function" && !escRegistered) {
      try {
        escRegistered = Boolean(
          globalShortcut.register("Escape", () => {
            sessionInterrupted = true;
            exitComputerUseSession(true);
          }),
        );
      } catch {
        escRegistered = false;
      }
    }
    return { ok: true, active: sessionActive, interrupted: sessionInterrupted };
  }

  function exitComputerUseSession(keepInterrupted = false) {
    sessionActive = false;
    if (!keepInterrupted) sessionInterrupted = false;
    hideBorderGlow();
    hideOverlay();
    if (escRegistered && globalShortcut && typeof globalShortcut.unregister === "function") {
      try {
        globalShortcut.unregister("Escape");
      } catch {}
      escRegistered = false;
    }
    return { ok: true, active: sessionActive, interrupted: sessionInterrupted };
  }

  function hideOverlay() {
    for (const win of [overlayWindow, cursorWindow]) {
      if (win && !win.isDestroyed()) {
        try {
          win.hide();
        } catch {}
      }
    }
  }

  function getPrimaryDisplayMetrics() {
    const display = screen?.getPrimaryDisplay?.();
    const logicalWidth = Math.max(1, Math.round(display?.size?.width || 1920));
    const logicalHeight = Math.max(1, Math.round(display?.size?.height || 1080));
    const scaleFactor = Number(display?.scaleFactor) > 0 ? Number(display.scaleFactor) : 1;
    return { logicalWidth, logicalHeight, scaleFactor };
  }

  function toDriverCoords(logicalX, logicalY, scaleFactor) {
    const factor = driver.usesPhysicalCoords ? scaleFactor : 1;
    return {
      x: Math.round(Number(logicalX) * factor),
      y: Math.round(Number(logicalY) * factor),
    };
  }

  async function captureScreen(command) {
    if (!desktopCapturer || typeof desktopCapturer.getSources !== "function") {
      return { ok: false, error: "Desktop screen capture is unavailable." };
    }
    hideOverlay();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const { logicalWidth, logicalHeight, scaleFactor } = getPrimaryDisplayMetrics();
    const targetWidth = Math.min(SCREENSHOT_MAX_WIDTH, Math.round(logicalWidth * scaleFactor));
    const targetHeight = Math.max(1, Math.round(targetWidth * (logicalHeight / logicalWidth)));

    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: targetWidth, height: targetHeight },
    });
    const primary = sources[0];
    if (!primary || !primary.thumbnail || primary.thumbnail.isEmpty()) {
      return { ok: false, error: "Failed to capture desktop screen." };
    }

    let image = primary.thumbnail;
    if (command.region && typeof command.region === "object") {
      const rx = Math.max(0, Math.round(Number(command.region.x) || 0));
      const ry = Math.max(0, Math.round(Number(command.region.y) || 0));
      const rw = Math.max(1, Math.round(Number(command.region.width) || logicalWidth));
      const rh = Math.max(1, Math.round(Number(command.region.height) || logicalHeight));
      const imgSize = image.getSize();
      const ratioX = imgSize.width / logicalWidth;
      const ratioY = imgSize.height / logicalHeight;
      const cropRect = {
        x: Math.min(imgSize.width - 1, Math.round(rx * ratioX)),
        y: Math.min(imgSize.height - 1, Math.round(ry * ratioY)),
        width: Math.max(1, Math.min(imgSize.width, Math.round(rw * ratioX))),
        height: Math.max(1, Math.min(imgSize.height, Math.round(rh * ratioY))),
      };
      if (cropRect.x + cropRect.width > imgSize.width) {
        cropRect.width = Math.max(1, imgSize.width - cropRect.x);
      }
      if (cropRect.y + cropRect.height > imgSize.height) {
        cropRect.height = Math.max(1, imgSize.height - cropRect.y);
      }
      image = image.crop(cropRect);
    }

    const size = image.getSize();
    const base64 = image.toPNG().toString("base64");
    if (base64.length > SCREENSHOT_MAX_BASE64) {
      return { ok: false, error: "Desktop screenshot exceeds maximum payload size." };
    }

    if (!command.region) {
      lastFullScreenshot = {
        imageWidth: size.width,
        imageHeight: size.height,
        logicalWidth,
        logicalHeight,
      };
    }

    return {
      ok: true,
      screenshotBase64: base64,
      mimeType: "image/png",
      logicalWidth,
      logicalHeight,
      imageWidth: size.width,
      imageHeight: size.height,
      scaleFactor,
    };
  }

  function resolveLogicalPoint(rawX, rawY, coordinateSpace, logicalWidth, logicalHeight) {
    let x = Number(rawX) || 0;
    let y = Number(rawY) || 0;
    if (coordinateSpace === "image" && lastFullScreenshot && lastFullScreenshot.imageWidth > 0 && lastFullScreenshot.imageHeight > 0) {
      x = (x * lastFullScreenshot.logicalWidth) / lastFullScreenshot.imageWidth;
      y = (y * lastFullScreenshot.logicalHeight) / lastFullScreenshot.imageHeight;
    }
    return {
      x: Math.max(0, Math.min(logicalWidth - 1, Math.round(x))),
      y: Math.max(0, Math.min(logicalHeight - 1, Math.round(y))),
    };
  }

  async function handleCommand(command) {
    if (!command || typeof command !== "object" || typeof command.op !== "string") {
      return { ok: false, error: "Invalid computer command." };
    }
    switch (command.op) {
      case "screenshot":
        return await captureScreen(command);
      case "metrics": {
        const { logicalWidth, logicalHeight, scaleFactor } = getPrimaryDisplayMetrics();
        const imageWidth = Math.min(SCREENSHOT_MAX_WIDTH, Math.round(logicalWidth * scaleFactor));
        const imageHeight = Math.max(1, Math.round(imageWidth * (logicalHeight / logicalWidth)));
        return {
          ok: true,
          logicalWidth,
          logicalHeight,
          imageWidth,
          imageHeight,
          scaleFactor,
        };
      }
      case "session_enter":
        return enterComputerUseSession();
      case "session_exit":
        return exitComputerUseSession(false);
      case "session_status":
        return { ok: true, active: sessionActive, interrupted: sessionInterrupted };
      case "hide_overlay":
        hideOverlay();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { ok: true };
      case "overlay": {
        showOverlay(
          typeof command.text === "string" && command.text.trim() ? command.text.trim() : "Agent 正在操作桌面",
          typeof command.x === "number" && typeof command.y === "number"
            ? { x: command.x, y: command.y, clicking: Boolean(command.clicking) }
            : undefined,
        );
        return { ok: true };
      }
      case "mouse": {
        const { logicalWidth, logicalHeight, scaleFactor } = getPrimaryDisplayMetrics();
        const coordinateSpace = command.coordinateSpace === "image" ? "image" : "logical";
        const { x, y } = resolveLogicalPoint(command.x, command.y, coordinateSpace, logicalWidth, logicalHeight);
        const driverCoords = toDriverCoords(x, y, scaleFactor);
        const action = String(command.action || "left_click");
        const payload = {
          op: "mouse",
          action,
          x: driverCoords.x,
          y: driverCoords.y,
          ...(command.toX !== undefined && command.toY !== undefined
            ? (() => {
                const toLogical = resolveLogicalPoint(command.toX, command.toY, coordinateSpace, logicalWidth, logicalHeight);
                const toDriver = toDriverCoords(toLogical.x, toLogical.y, scaleFactor);
                return { toX: toDriver.x, toY: toDriver.y };
              })()
            : {}),
          ...(command.deltaX !== undefined ? { deltaX: Math.round(Number(command.deltaX) || 0) } : {}),
          ...(command.deltaY !== undefined ? { deltaY: Math.round(Number(command.deltaY) || 0) } : {}),
          ...(typeof command.button === "string" ? { button: command.button } : {}),
          ...(Array.isArray(command.modifiers) ? { modifiers: command.modifiers } : {}),
        };
        showOverlay("Agent 正在操作桌面鼠标", {
          x,
          y,
          clicking: action !== "move" && action !== "scroll",
        });
        const res = await driver.execute(payload);
        return res?.ok
          ? {
              ok: true,
              x,
              y,
              coordinateSpace,
              action,
              ...(res.feedback ? { feedback: res.feedback } : {}),
            }
          : { ok: false, error: res?.error || "Mouse action failed." };
      }
      case "keyboard": {
        showOverlay("Agent 正在输入桌面按键");
        const res = await driver.execute({
          op: "keyboard",
          action: String(command.action || "type"),
          ...(typeof command.text === "string" ? { text: command.text } : {}),
          ...(Array.isArray(command.keys) ? { keys: command.keys } : {}),
        });
        return res?.ok
          ? {
              ok: true,
              action: command.action,
              ...(res.feedback ? { feedback: res.feedback } : {}),
            }
          : { ok: false, error: res?.error || "Keyboard action failed." };
      }
      case "windows": {
        const res = await driver.execute({
          op: "windows",
          action: String(command.action || "list"),
          ...(typeof command.title === "string" ? { title: command.title } : {}),
        });
        if (!res?.ok) return { ok: false, error: res?.error || "Window operation failed." };
        const { scaleFactor } = getPrimaryDisplayMetrics();
        const factor = driver.usesPhysicalCoords ? scaleFactor : 1;
        const mapWindow = (win) => ({
          ...(typeof win.zOrder === "number" ? { zOrder: win.zOrder } : {}),
          ...(typeof win.isForeground === "boolean" ? { isForeground: win.isForeground } : {}),
          ...(win.handle ? { handle: win.handle } : {}),
          ...(win.className ? { className: win.className } : {}),
          title: win.title,
          x: Math.round(win.x / factor),
          y: Math.round(win.y / factor),
          width: Math.round(win.width / factor),
          height: Math.round(win.height / factor),
        });
        return {
          ok: true,
          ...(res.foregroundWindow ? { foregroundWindow: res.foregroundWindow } : {}),
          ...(Array.isArray(res.windows) ? { windows: res.windows.map(mapWindow) } : {}),
          ...(res.focused ? { focused: res.focused.x !== undefined ? mapWindow(res.focused) : res.focused } : {}),
          ...(res.feedback ? { feedback: res.feedback } : {}),
        };
      }
      case "wait": {
        if (typeof command.windowTitle === "string" && command.windowTitle.trim()) {
          const needle = command.windowTitle.trim().toLowerCase();
          const timeoutMs = Math.min(Math.max(Math.round(Number(command.timeoutMs) || 10_000), 200), 30_000);
          const startedAt = Date.now();
          while (Date.now() - startedAt < timeoutMs) {
            const listRes = await driver.execute({ op: "windows", action: "list" });
            const matched = Array.isArray(listRes?.windows)
              ? listRes.windows.find((w) => String(w.title || "").toLowerCase().includes(needle))
              : null;
            if (matched) {
              return {
                ok: true,
                waitedMs: Date.now() - startedAt,
                matchedWindow: matched,
                ...(listRes?.foregroundWindow ? { foregroundWindow: listRes.foregroundWindow } : {}),
              };
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          return {
            ok: false,
            error: `Timed out after ${timeoutMs}ms waiting for window containing "${command.windowTitle.trim()}".`,
          };
        }
        const ms = Math.min(Math.max(Math.round(Number(command.ms) || 500), 50), 30_000);
        await new Promise((resolve) => setTimeout(resolve, ms));
        return { ok: true, waitedMs: ms };
      }
      default:
        return { ok: false, error: `Unsupported computer op: ${command.op}` };
    }
  }

  function stop() {
    if (overlayHideTimer) {
      clearTimeout(overlayHideTimer);
      overlayHideTimer = null;
    }
    exitComputerUseSession(false);
    for (const win of [overlayWindow, cursorWindow, ...borderWindows]) {
      if (win && !win.isDestroyed()) {
        try {
          win.close();
        } catch {}
      }
    }
    overlayWindow = null;
    cursorWindow = null;
    borderWindows = [];
    driver.dispose();
  }

  return {
    handleCommand,
    stop,
  };
}

module.exports = { createComputerHostController };
