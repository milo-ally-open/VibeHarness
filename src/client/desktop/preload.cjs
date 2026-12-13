const { contextBridge, ipcRenderer } = require("electron");

const listeners = new Set();
ipcRenderer.on("vibeharness:window-state", (_event, maximized) => {
  for (const listener of listeners) listener(Boolean(maximized));
});

contextBridge.exposeInMainWorld("vibeHarness", {
  controlWindow(action) {
    ipcRenderer.send("vibeharness:window-control", action);
  },
  getWindowState() {
    return ipcRenderer.invoke("vibeharness:window-state");
  },
  selectWorkspace() {
    return ipcRenderer.invoke("vibeharness:select-workspace");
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
  listWorkspaces() {
    return ipcRenderer.invoke("vibeharness:list-workspaces");
  },
  saveSessionExport(filename, content) {
    return ipcRenderer.invoke("vibeharness:save-session-export", { filename, content });
  },
  onWindowStateChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
});
