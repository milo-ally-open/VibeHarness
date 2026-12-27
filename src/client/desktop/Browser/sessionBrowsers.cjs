// Each session owns its native page and navigation history while the app is open.
function createSessionBrowsers(options) {
  const createController = options.createController ?? require("./embeddedBrowser.cjs").createEmbeddedBrowserController;
  const controllers = new Map();
  let scope = "";
  function current() {
    if (!controllers.has(scope)) {
      const owner = scope;
      controllers.set(owner, createController({
        ...options,
        isActive: () => scope === owner,
        getInitialUrl: () => options.getInitialUrl?.(owner) || "",
        onUrlChange: (url) => options.onUrlChange?.(owner, url),
      }));
    }
    return controllers.get(scope);
  }
  function setScope(next) {
    const key = typeof next === "string" && next.length <= 128 ? next : "";
    if (key === scope) return current().getState();
    controllers.get(scope)?.setBounds({ visible: false });
    scope = key;
    current().applySettingsChange();
    return current().getState();
  }
  const api = { setScope };
  api.releaseScope = (key) => {
    const controller = controllers.get(key);
    if (!controller) return;
    controller.dispose();
    controllers.delete(key);
    if (scope === key) scope = "";
  };
  for (const method of ["navigate", "openInEmbedded", "home", "setBounds", "setZoom",
    "back", "forward", "reload", "getState", "getAgentWebContents", "revealForAgent",
    "openInExternal", "listCookies", "clearCookies", "clearStorage"]) {
    api[method] = (...args) => current()[method](...args);
  }
  api.applySettingsChange = () => {
    // Settings are applied lazily to inactive pages when they are selected.
    current().applySettingsChange();
  };
  api.dispose = () => {
    for (const controller of controllers.values()) controller.dispose();
    controllers.clear();
  };
  return api;
}

module.exports = { createSessionBrowsers };
