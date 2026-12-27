const fs = require("node:fs");

function shouldShowDesktopNotification(mainWindow) {
  if (!mainWindow || (typeof mainWindow.isDestroyed === "function" && mainWindow.isDestroyed())) {
    return false;
  }
  if (typeof mainWindow.isMinimized === "function" && mainWindow.isMinimized()) return true;
  if (typeof mainWindow.isVisible === "function" && !mainWindow.isVisible()) return true;
  if (typeof mainWindow.isFocused === "function" && !mainWindow.isFocused()) return true;
  return false;
}

function createNativeNotificationController({
  Notification,
  getMainWindow,
  appLogoPath,
  onActivateSession,
}) {
  const activeNotifications = new Set();
  const hasLogo = Boolean(appLogoPath && fs.existsSync(appLogoPath));

  function show({ sessionId, workspacePath, title = "VibeHarness", body = "" }) {
    const mainWindow = typeof getMainWindow === "function" ? getMainWindow() : null;
    if (!shouldShowDesktopNotification(mainWindow)) return false;
    if (!Notification || (typeof Notification.isSupported === "function" && !Notification.isSupported())) {
      return false;
    }

    const notification = new Notification({
      title,
      body,
      ...(hasLogo ? { icon: appLogoPath } : {}),
      // Keep Windows system ding muted so VibeHarness's configurable completion chime controls audio.
      silent: true,
    });
    activeNotifications.add(notification);

    const cleanup = () => {
      activeNotifications.delete(notification);
    };
    notification.once?.("close", cleanup);
    notification.once?.("failed", cleanup);
    notification.once?.("click", () => {
      cleanup();
      if (typeof onActivateSession === "function") {
        onActivateSession({ sessionId, workspacePath });
      }
    });
    notification.show();
    return true;
  }

  function dispose() {
    for (const notification of activeNotifications) {
      try {
        notification.close?.();
      } catch {
        // Ignore already-closed OS notification handles on shutdown.
      }
    }
    activeNotifications.clear();
  }

  return { show, dispose };
}

module.exports = {
  createNativeNotificationController,
  shouldShowDesktopNotification,
};
