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
  onWindowStateChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
});
