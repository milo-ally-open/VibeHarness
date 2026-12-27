const { contextBridge, ipcRenderer } = require("electron");

const listeners = new Set();
const notificationListeners = new Set();
const terminalDataListeners = new Set();
const terminalExitListeners = new Set();
const browserStateListeners = new Set();
const browserAgentOpenListeners = new Set();
ipcRenderer.on("vibeharness:window-state", (_event, maximized) => {
  for (const listener of listeners) listener(Boolean(maximized));
});
ipcRenderer.on("vibeharness:focus-session", (_event, target) => {
  for (const listener of notificationListeners) listener(target);
});
ipcRenderer.on("vibeharness:terminal-data", (_event, payload) => {
  for (const listener of terminalDataListeners) listener(payload);
});
ipcRenderer.on("vibeharness:terminal-exit", (_event, payload) => {
  for (const listener of terminalExitListeners) listener(payload);
});
ipcRenderer.on("vibeharness:browser-state", (_event, payload) => {
  for (const listener of browserStateListeners) listener(payload);
});
ipcRenderer.on("vibeharness:browser-agent-open", (_event, payload) => {
  for (const listener of browserAgentOpenListeners) listener(payload);
});

contextBridge.exposeInMainWorld("vibeHarness", {
  controlWindow(action) {
    ipcRenderer.send("vibeharness:window-control", action);
  },
  notifyAgentRunEnded(payload) {
    return ipcRenderer.invoke("vibeharness:notify-agent-run-ended", payload);
  },
  onNotificationSession(listener) {
    notificationListeners.add(listener);
    return () => notificationListeners.delete(listener);
  },
  getWindowState() {
    return ipcRenderer.invoke("vibeharness:window-state");
  },
  selectWorkspace() {
    return ipcRenderer.invoke("vibeharness:select-workspace");
  },
  addWorkspace() {
    return ipcRenderer.invoke("vibeharness:add-workspace");
  },
  removeWorkspace(workspace) {
    return ipcRenderer.invoke("vibeharness:remove-workspace", workspace);
  },
  selectComposerAttachments(kind) {
    return ipcRenderer.invoke("vibeharness:select-composer-attachments", kind);
  },
  selectExtensionSource(kind) {
    return ipcRenderer.invoke("vibeharness:select-extension-source", kind);
  },
  selectSkillSource(kind) {
    return ipcRenderer.invoke("vibeharness:select-skill-source", kind);
  },
  activateWorkspace(workspace) {
    return ipcRenderer.invoke("vibeharness:activate-workspace", workspace);
  },
  prewarmWorkspace(workspace) {
    return ipcRenderer.invoke("vibeharness:prewarm-workspace", workspace);
  },
  listWorkspaces() {
    return ipcRenderer.invoke("vibeharness:list-workspaces");
  },
  listWorkspaceDefinitions() {
    return ipcRenderer.invoke("vibeharness:list-workspace-definitions");
  },
  addWorkspaceFolder(workspace) {
    return ipcRenderer.invoke("vibeharness:add-workspace-folder", workspace);
  },
  removeWorkspaceFolder(workspace, folderIdOrPath) {
    return ipcRenderer.invoke("vibeharness:remove-workspace-folder", workspace, folderIdOrPath);
  },
  listWorkspaceSessions(workspace) {
    return ipcRenderer.invoke("vibeharness:list-workspace-sessions", workspace);
  },
  setMcpCredentials(env) {
    return ipcRenderer.invoke("vibeharness:set-mcp-credentials", env);
  },
  getWorkspaceNames() {
    return ipcRenderer.invoke("vibeharness:get-workspace-names");
  },
  setWorkspaceName(workspace, name) {
    return ipcRenderer.invoke("vibeharness:set-workspace-name", workspace, name);
  },
  revealWorkspace(workspace, folderPath) {
    return ipcRenderer.invoke("vibeharness:reveal-workspace", workspace, folderPath);
  },
  getStartupWallpaper() {
    return ipcRenderer.sendSync("vibeharness:startup-wallpaper");
  },
  getStartupNotificationSound() {
    return ipcRenderer.sendSync("vibeharness:startup-notification-sound");
  },
  getNotificationSoundSettings() {
    return ipcRenderer.invoke("vibeharness:get-notification-sound");
  },
  importNotificationSound() {
    return ipcRenderer.invoke("vibeharness:import-notification-sound");
  },
  updateNotificationSound(patch) {
    return ipcRenderer.invoke("vibeharness:update-notification-sound", patch);
  },
  resetNotificationSound() {
    return ipcRenderer.invoke("vibeharness:reset-notification-sound");
  },
  rendererState: {
    getSync() {
      return ipcRenderer.sendSync("vibeharness:renderer-state-get");
    },
    set(key, value) {
      ipcRenderer.send("vibeharness:renderer-state-set", { key, value });
    },
    remove(removeKey) {
      ipcRenderer.send("vibeharness:renderer-state-set", { removeKey });
    },
    clear() {
      ipcRenderer.send("vibeharness:renderer-state-set", { clear: true });
    },
    flushSync() {
      return ipcRenderer.sendSync("vibeharness:renderer-state-flush");
    },
  },
  importWallpapers(kind) {
    return ipcRenderer.invoke("vibeharness:import-wallpapers", kind);
  },
  updateWallpaper(patch) {
    return ipcRenderer.invoke("vibeharness:update-wallpaper", patch);
  },
  removeWallpaper(fileName) {
    return ipcRenderer.invoke("vibeharness:remove-wallpaper", fileName);
  },
  saveSessionExport(filename, content) {
    return ipcRenderer.invoke("vibeharness:save-session-export", { filename, content });
  },
  onWindowStateChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  terminal: {
    create(options) { return ipcRenderer.invoke("vibeharness:terminal-create", options); },
    write(id, data) { return ipcRenderer.invoke("vibeharness:terminal-write", id, data); },
    resize(id, cols, rows) { return ipcRenderer.invoke("vibeharness:terminal-resize", id, cols, rows); },
    kill(id) { return ipcRenderer.invoke("vibeharness:terminal-kill", id); },
    onData(listener) {
      terminalDataListeners.add(listener);
      return () => terminalDataListeners.delete(listener);
    },
    onExit(listener) {
      terminalExitListeners.add(listener);
      return () => terminalExitListeners.delete(listener);
    },
  },
  browser: {
    setScope(scope) { return ipcRenderer.invoke("vibeharness:browser-scope", scope); },
    releaseScope(scope) { return ipcRenderer.invoke("vibeharness:browser-release-scope", scope); },
    navigate(url) { return ipcRenderer.invoke("vibeharness:browser-navigate", url); },
    openEmbedded(url) { return ipcRenderer.invoke("vibeharness:browser-open-embedded", url); },
    home() { return ipcRenderer.invoke("vibeharness:browser-home"); },
    back() { return ipcRenderer.invoke("vibeharness:browser-back"); },
    forward() { return ipcRenderer.invoke("vibeharness:browser-forward"); },
    reload() { return ipcRenderer.invoke("vibeharness:browser-reload"); },
    setBounds(bounds) { return ipcRenderer.invoke("vibeharness:browser-set-bounds", bounds); },
    setZoom(zoomFactor) { return ipcRenderer.invoke("vibeharness:browser-set-zoom", zoomFactor); },
    getState() { return ipcRenderer.invoke("vibeharness:browser-get-state"); },
    openExternal(url) { return ipcRenderer.invoke("vibeharness:browser-open-external", url); },
    getSettings() { return ipcRenderer.invoke("vibeharness:browser-get-settings"); },
    updateSettings(patch) { return ipcRenderer.invoke("vibeharness:browser-update-settings", patch); },
    listCookies(filter) { return ipcRenderer.invoke("vibeharness:browser-list-cookies", filter); },
    clearCookies(domain) { return ipcRenderer.invoke("vibeharness:browser-clear-cookies", domain); },
    clearStorage() { return ipcRenderer.invoke("vibeharness:browser-clear-storage"); },
    onStateChange(listener) {
      browserStateListeners.add(listener);
      return () => browserStateListeners.delete(listener);
    },
    onAgentOpen(listener) {
      browserAgentOpenListeners.add(listener);
      return () => browserAgentOpenListeners.delete(listener);
    },
  },
});
