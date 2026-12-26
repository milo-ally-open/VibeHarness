/**
 * Cross-platform Desktop ComputerUse Host Controller (Electron Main Process).
 *
 * Single Source of Truth for:
 * - Takeover session lifecycle (`session_enter` / `session_exit` / `session_status` / `clearInterrupt`)
 * - Codex-style glowing screen borders + non-focus-stealing top pill with clickable "Stop (Esc)"
 * - Non-intrusive physical Esc detection on Windows (GetAsyncKeyState) + globalShortcut fallback on macOS/Linux
 * - Instant modifier cleanup + OS cursor restoration + active Agent run abort on Esc
 * - Screen capture (`desktopCapturer`) and native input execution via `drivers/index.cjs`
 */
const electron = require("electron");
const { createPlatformDriver } = require("./drivers/index.cjs");

const SCREENSHOT_MAX_WIDTH = 1568;
const SCREENSHOT_MAX_BASE64 = 3_000_000;
const ESC_POLL_INTERVAL_MS = 25;
const TAKEOVER_EXITED_ERROR =
  "User exited Computer Use takeover mode (Esc / Stop). Desktop control was returned to the user and this action was cancelled; the Agent itself was not aborted and may continue without desktop control or call session(action='enter') to re-enter if needed.";

function createComputerHostController(options = {}) {
  const BrowserWindow = options.BrowserWindow || electron.BrowserWindow;
  const desktopCapturer = options.desktopCapturer || electron.desktopCapturer;
  const screen = options.screen || electron.screen;
  const globalShortcut = options.globalShortcut || electron.globalShortcut;
  const platform = options.platform || process.platform;
  const shouldUseGlobalShortcut = Boolean(options.globalShortcut) || platform !== "win32";
  const driver = options.executeNative
    ? {
        usesPhysicalCoords: platform === "win32",
        execute: options.executeNative,
        ...(typeof options.pollEscPressed === "function" ? { pollEscPressed: options.pollEscPressed } : {}),
        ...(typeof options.resetEscLatch === "function" ? { resetEscLatch: options.resetEscLatch } : {}),
        ...(typeof options.releaseAllModifiers === "function" ? { releaseAllModifiers: options.releaseAllModifiers } : {}),
        ...(typeof options.enterTakeoverCursor === "function" ? { enterTakeoverCursor: options.enterTakeoverCursor } : {}),
        ...(typeof options.exitTakeoverCursor === "function" ? { exitTakeoverCursor: options.exitTakeoverCursor } : {}),
        ...(typeof options.suppressEsc === "function" ? { suppressEsc: options.suppressEsc } : {}),
        ...(typeof options.abortWorker === "function" ? { abortWorker: options.abortWorker } : {}),
        dispose() {},
      }
    : createPlatformDriver(platform, {
        ...(typeof options.getTempDir === "function" ? { getTempDir: options.getTempDir } : {}),
        ...(typeof options.tempDir === "string" ? { tempDir: options.tempDir } : {}),
        ...(typeof options.getBunExecutable === "function" ? { getBunExecutable: options.getBunExecutable } : {}),
        ...(typeof options.bunExecutable === "string" ? { bunExecutable: options.bunExecutable } : {}),
        ...(typeof options.forceWorker === "boolean" ? { forceWorker: options.forceWorker } : {}),
        onEsc: (source) => interruptComputerUse(source || "worker-esc"),
      });

  let overlayWindow = null;
  let overlayDesiredShowStop = true;
  let borderWindows = [];
  let toastHideTimer = null;
  let escPollTimer = null;
  let lastFullScreenshot = null;
  let sessionActive = false;
  let pendingTakeoverExitNotice = false;
  let inFlightActionCount = 0;
  let abortEpoch = 0;
  let suppressEscUntil = 0;
  let escRegistered = false;

  function setStatusPillText(text, showStop = true) {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    const escapedText = JSON.stringify(String(text));
    void overlayWindow.webContents
      .executeJavaScript(`window.__vhSetStatus && window.__vhSetStatus(${escapedText}, ${Boolean(showStop)})`)
      .catch(() => undefined);
  }

  function showOverlay(statusText = "Agent 正在操作桌面 · 按 Esc 退出", showStop = true) {
    if (!BrowserWindow || !screen || options.disableOverlay) return;
    try {
      overlayDesiredShowStop = Boolean(showStop);
      if (toastHideTimer) {
        clearTimeout(toastHideTimer);
        toastHideTimer = null;
      }
      if (!overlayWindow || overlayWindow.isDestroyed()) {
        const display = screen.getPrimaryDisplay();
        const width = 320;
        const height = 40;
        const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
        const y = Math.round(display.workArea.y + 8);
        overlayWindow = new BrowserWindow({
          x,
          y,
          width,
          height,
          show: false,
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
        overlayWindow.setIgnoreMouseEvents(!overlayDesiredShowStop);
        overlayWindow.setAlwaysOnTop(true, "screen-saver");
        overlayWindow.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
        overlayWindow.once("ready-to-show", () => {
          if (overlayWindow && !overlayWindow.isDestroyed() && (sessionActive || toastHideTimer)) {
            overlayWindow.setIgnoreMouseEvents(!overlayDesiredShowStop);
            overlayWindow.showInactive();
          }
        });
        overlayWindow.setAlwaysOnTop(true, "screen-saver");
        overlayWindow.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
        overlayWindow.webContents.on("will-navigate", (event, targetUrl) => {
          if (typeof targetUrl === "string" && targetUrl.startsWith("vibe-cu://exit")) {
            event.preventDefault();
            interruptComputerUse("stop-button");
          }
        });
        const html = `<!doctype html><html><body style="margin:0;background:transparent;display:flex;justify-content:center;align-items:center;height:100vh;font-family:-apple-system,Segoe UI,sans-serif;user-select:none;">
          <div style="display:inline-flex;align-items:center;gap:8px;padding:5px 8px 5px 12px;border-radius:999px;background:rgba(15,23,42,0.92);border:1px solid rgba(99,102,241,0.65);color:#f8fafc;font-size:12px;font-weight:600;box-shadow:0 4px 18px rgba(0,0,0,0.4);">
            <span id="vh-dot" style="width:7px;height:7px;border-radius:999px;background:#38bdf8;box-shadow:0 0 8px #38bdf8;flex-shrink:0;"></span>
            <span id="vh-status">${statusText}</span>
            <a id="vh-stop" href="vibe-cu://exit" style="margin-left:4px;padding:2px 8px;border-radius:999px;background:rgba(239,68,68,0.22);border:1px solid rgba(248,113,113,0.55);color:#fecaca;font-size:11px;font-weight:600;text-decoration:none;cursor:pointer;">停止</a>
          </div>
          <script>
            window.__vhSetStatus = (text, showStop) => {
              const s = document.getElementById("vh-status");
              const b = document.getElementById("vh-stop");
              const d = document.getElementById("vh-dot");
              if (s) s.textContent = text;
              if (b) b.style.display = showStop ? "inline-block" : "none";
              if (d) d.style.background = showStop ? "#38bdf8" : "#f87171";
            };
          </script>
        </body></html>`;
        void overlayWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      } else {
        setStatusPillText(statusText, showStop);
        overlayWindow.setIgnoreMouseEvents(!showStop);
        overlayWindow.showInactive();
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
      const t = 12;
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
            show: false,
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
          win.setAlwaysOnTop(true, "screen-saver");
          win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
          win.once("ready-to-show", () => {
            if (!win.isDestroyed() && sessionActive) {
              win.showInactive();
            }
          });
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

  function hideOverlayWindows() {
    hideBorderGlow();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      try {
        overlayWindow.hide();
      } catch {}
    }
  }

  function stopEscMonitors() {
    if (escPollTimer) {
      clearInterval(escPollTimer);
      escPollTimer = null;
    }
    if (escRegistered && globalShortcut && typeof globalShortcut.unregister === "function") {
      try {
        globalShortcut.unregister("Escape");
      } catch {}
      escRegistered = false;
    }
  }

  function startEscMonitors() {
    if (typeof driver.pollEscPressed === "function") {
      driver.resetEscLatch?.();
      if (!escPollTimer) {
        escPollTimer = setInterval(() => {
          if (!sessionActive) return;
          if (Date.now() < suppressEscUntil) {
            // Consume any latched state from Agent's own Esc injection without interrupting.
            driver.pollEscPressed();
            return;
          }
          if (driver.pollEscPressed()) {
            interruptComputerUse("esc");
          }
        }, ESC_POLL_INTERVAL_MS);
      }
    }
    if (shouldUseGlobalShortcut && globalShortcut && typeof globalShortcut.register === "function" && !escRegistered) {
      try {
        escRegistered = Boolean(
          globalShortcut.register("Escape", () => {
            if (Date.now() < suppressEscUntil) return;
            interruptComputerUse("global-shortcut");
          }),
        );
      } catch {
        escRegistered = false;
      }
    }
  }

  function cleanupTakeoverHardware(skipWorkerRoundtrip = false) {
    if (skipWorkerRoundtrip) return;
    try { void Promise.resolve(driver.abortWorker?.()).catch(() => undefined); } catch {}
    try { void Promise.resolve(driver.releaseAllModifiers?.()).catch(() => undefined); } catch {}
    try { void Promise.resolve(driver.exitTakeoverCursor?.()).catch(() => undefined); } catch {}
  }

  function interruptComputerUse(source = "esc") {
    abortEpoch += 1;
    sessionActive = false;
    // Notify the next implicit desktop call once if no call was in-flight to receive the notice.
    pendingTakeoverExitNotice = inFlightActionCount === 0;
    stopEscMonitors();
    // win32Worker already released modifiers and restored the cursor before pushing "esc_pressed".
    cleanupTakeoverHardware(source === "worker-esc");
    hideBorderGlow();
    if (!options.disableOverlay && BrowserWindow && screen) {
      showOverlay("已按 Esc 退出桌面控制", false);
      toastHideTimer = setTimeout(() => {
        toastHideTimer = null;
        if (!sessionActive) hideOverlayWindows();
      }, 1200);
    } else {
      hideOverlayWindows();
    }
    const onExitHook = options.onTakeoverExit || options.onInterrupt;
    if (typeof onExitHook === "function") {
      try {
        void Promise.resolve(onExitHook(source)).catch(() => undefined);
      } catch {}
    }
    return { ok: true, active: false, takeoverExited: true, interrupted: false };
  }

  function enterComputerUseSession() {
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    pendingTakeoverExitNotice = false;
    sessionActive = true;
    driver.enterTakeoverCursor?.();
    ensureBorderGlow();
    showOverlay("Agent 正在操控桌面 · 按 Esc 退出", true);
    startEscMonitors();
    return { ok: true, active: sessionActive, takeoverExited: false, interrupted: false };
  }

  function exitComputerUseSession() {
    abortEpoch += 1;
    sessionActive = false;
    pendingTakeoverExitNotice = false;
    stopEscMonitors();
    cleanupTakeoverHardware();
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    hideOverlayWindows();
    return { ok: true, active: sessionActive, takeoverExited: false, interrupted: false };
  }

  function clearInterrupt() {
    pendingTakeoverExitNotice = false;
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
    const restoreAfterCapture = sessionActive;
    hideOverlayWindows();
    await new Promise((resolve) => setTimeout(resolve, 25));

    try {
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
    } finally {
      if (restoreAfterCapture && sessionActive) {
        ensureBorderGlow();
        showOverlay("Agent 正在操控桌面 · 按 Esc 退出", true);
      }
    }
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

  function consumeTakeoverExitNotice() {
    if (!pendingTakeoverExitNotice) return null;
    pendingTakeoverExitNotice = false;
    return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
  }

  function ensureActiveForAction() {
    const exitNotice = consumeTakeoverExitNotice();
    if (exitNotice) return exitNotice;
    if (!sessionActive) {
      return enterComputerUseSession();
    }
    return { ok: true };
  }

  async function withInFlightAction(fn) {
    inFlightActionCount += 1;
    try {
      return await fn();
    } finally {
      inFlightActionCount = Math.max(0, inFlightActionCount - 1);
    }
  }

  async function handleCommand(command) {
    if (!command || typeof command !== "object" || typeof command.op !== "string") {
      return { ok: false, error: "Invalid computer command." };
    }
    switch (command.op) {
      case "session_enter":
        return enterComputerUseSession();
      case "session_exit":
        return exitComputerUseSession();
      case "session_status":
        return {
          ok: true,
          active: sessionActive,
          takeoverExited: pendingTakeoverExitNotice,
          interrupted: false,
        };
      case "session_clear_interrupt":
        clearInterrupt();
        return { ok: true, active: sessionActive, takeoverExited: false, interrupted: false };
      case "metrics": {
        const { logicalWidth, logicalHeight, scaleFactor } = getPrimaryDisplayMetrics();
        const imageWidth = Math.min(SCREENSHOT_MAX_WIDTH, Math.round(logicalWidth * scaleFactor));
        const imageHeight = Math.max(1, Math.round(imageWidth * (logicalHeight / logicalWidth)));
        return { ok: true, logicalWidth, logicalHeight, imageWidth, imageHeight, scaleFactor };
      }
      case "hide_overlay":
        hideOverlayWindows();
        await new Promise((resolve) => setTimeout(resolve, 35));
        return { ok: true };
      case "overlay": {
        const exitNotice = consumeTakeoverExitNotice();
        if (exitNotice) return exitNotice;
        showOverlay(
          typeof command.text === "string" && command.text.trim() ? command.text.trim() : "Agent 正在操控桌面 · 按 Esc 退出",
          sessionActive,
        );
        return { ok: true };
      }
      case "screenshot": {
        const guard = ensureActiveForAction();
        if (!guard.ok) return guard;
        const epochAtStart = abortEpoch;
        return await withInFlightAction(async () => {
          const result = await captureScreen(command);
          if (epochAtStart !== abortEpoch) {
            return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
          }
          return result;
        });
      }
      case "mouse": {
        const guard = ensureActiveForAction();
        if (!guard.ok) return guard;
        const epochAtStart = abortEpoch;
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
        return await withInFlightAction(async () => {
          try {
            const res = await driver.execute(payload, {
              shouldAbort: () => epochAtStart !== abortEpoch,
            });
            if (epochAtStart !== abortEpoch) {
              return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
            }
            return res?.ok
              ? {
                  ok: true,
                  x,
                  y,
                  logicalPos: { x, y },
                  coordinateSpace,
                  action,
                  ...(res.feedback ? { feedback: res.feedback } : {}),
                }
              : { ok: false, error: res?.error || "Mouse action failed." };
          } catch (error) {
            if (epochAtStart !== abortEpoch) {
              return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
            }
            cleanupTakeoverHardware();
            return {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        });
      }
      case "keyboard": {
        const guard = ensureActiveForAction();
        if (!guard.ok) return guard;
        const epochAtStart = abortEpoch;
        const keys = Array.isArray(command.keys) ? command.keys.map(String) : [];
        if (keys.some((k) => {
          const lower = k.trim().toLowerCase();
          return lower === "esc" || lower === "escape";
        })) {
          suppressEscUntil = Date.now() + 260;
          await driver.suppressEsc?.(260);
        }
        return await withInFlightAction(async () => {
          try {
            const res = await driver.execute(
              {
                op: "keyboard",
                action: String(command.action || "type"),
                ...(typeof command.text === "string" ? { text: command.text } : {}),
                ...(Array.isArray(command.keys) ? { keys: command.keys } : {}),
              },
              { shouldAbort: () => epochAtStart !== abortEpoch },
            );
            if (epochAtStart !== abortEpoch) {
              return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
            }
            return res?.ok
              ? {
                  ok: true,
                  action: command.action,
                  ...(res.feedback ? { feedback: res.feedback } : {}),
                }
              : { ok: false, error: res?.error || "Keyboard action failed." };
          } catch (error) {
            if (epochAtStart !== abortEpoch) {
              return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
            }
            cleanupTakeoverHardware();
            return {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        });
      }
      case "windows": {
        const action = String(command.action || "list");
        if (action === "focus") {
          const exitNotice = consumeTakeoverExitNotice();
          if (exitNotice) return exitNotice;
        }
        const epochAtStart = abortEpoch;
        const res = await withInFlightAction(async () => await driver.execute(
          {
            op: "windows",
            action,
            ...(typeof command.title === "string" ? { title: command.title } : {}),
          },
          { shouldAbort: () => epochAtStart !== abortEpoch },
        ));
        if (action === "focus" && epochAtStart !== abortEpoch) {
          return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
        }
        if (!res?.ok) {
          return {
            ok: false,
            ...(res?.foregroundWindow ? { foregroundWindow: res.foregroundWindow } : {}),
            ...(Array.isArray(res?.windows) ? { windows: res.windows } : {}),
            error: res?.error || "Window operation failed.",
          };
        }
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
        const exitNotice = consumeTakeoverExitNotice();
        if (exitNotice) return exitNotice;
        const epochAtStart = abortEpoch;
        return await withInFlightAction(async () => {
          if (typeof command.windowTitle === "string" && command.windowTitle.trim()) {
            const needle = command.windowTitle.trim().toLowerCase();
            const timeoutMs = Math.min(Math.max(Math.round(Number(command.timeoutMs) || 10_000), 200), 30_000);
            const startedAt = Date.now();
            while (Date.now() - startedAt < timeoutMs) {
              if (epochAtStart !== abortEpoch) {
                return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
              }
              const listRes = await driver.execute({ op: "windows", action: "list" });
              if (epochAtStart !== abortEpoch) {
                return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
              }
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
              await new Promise((resolve) => setTimeout(resolve, 150));
            }
            return {
              ok: false,
              error: `Timed out after ${timeoutMs}ms waiting for window containing "${command.windowTitle.trim()}".`,
            };
          }
          const ms = Math.min(Math.max(Math.round(Number(command.ms) || 500), 50), 30_000);
          const startedAt = Date.now();
          while (Date.now() - startedAt < ms) {
            if (epochAtStart !== abortEpoch) {
              return { ok: false, active: false, takeoverExited: true, interrupted: false, error: TAKEOVER_EXITED_ERROR };
            }
            await new Promise((resolve) => setTimeout(resolve, Math.min(50, ms - (Date.now() - startedAt))));
          }
          return { ok: true, waitedMs: ms };
        });
      }
      default:
        return { ok: false, error: `Unsupported computer op: ${command.op}` };
    }
  }

  function stop() {
    exitComputerUseSession(false);
    for (const win of [overlayWindow, ...borderWindows]) {
      if (win && !win.isDestroyed()) {
        try {
          win.close();
        } catch {}
      }
    }
    overlayWindow = null;
    borderWindows = [];
    driver.dispose();
  }

  return {
    handleCommand,
    clearInterrupt,
    interrupt: interruptComputerUse,
    stop,
  };
}

module.exports = { createComputerHostController };
