const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DEFAULT_WINDOW_BOUNDS = Object.freeze({
  width: 1440,
  height: 920,
  minWidth: 940,
  minHeight: 640,
  maximized: false,
});

function sanitizeEmbeddedBrowserUrl(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function sanitizeWindowBounds(raw) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const width = typeof input.width === "number" && Number.isFinite(input.width)
    ? Math.max(DEFAULT_WINDOW_BOUNDS.minWidth, Math.round(input.width))
    : DEFAULT_WINDOW_BOUNDS.width;
  const height = typeof input.height === "number" && Number.isFinite(input.height)
    ? Math.max(DEFAULT_WINDOW_BOUNDS.minHeight, Math.round(input.height))
    : DEFAULT_WINDOW_BOUNDS.height;
  const hasPosition = typeof input.x === "number"
    && Number.isFinite(input.x)
    && typeof input.y === "number"
    && Number.isFinite(input.y);
  return {
    width,
    height,
    ...(hasPosition ? { x: Math.round(input.x), y: Math.round(input.y) } : {}),
    maximized: Boolean(input.maximized),
  };
}

function clampWindowBounds(saved, displays, defaults = DEFAULT_WINDOW_BOUNDS) {
  const normalized = sanitizeWindowBounds(saved);
  const minWidth = defaults.minWidth ?? DEFAULT_WINDOW_BOUNDS.minWidth;
  const minHeight = defaults.minHeight ?? DEFAULT_WINDOW_BOUNDS.minHeight;
  let width = Math.max(minWidth, normalized.width);
  let height = Math.max(minHeight, normalized.height);

  if (!Array.isArray(displays) || displays.length === 0) {
    return {
      width,
      height,
      ...(typeof normalized.x === "number" && typeof normalized.y === "number"
        ? { x: normalized.x, y: normalized.y }
        : {}),
      maximized: normalized.maximized,
    };
  }

  const validAreas = displays
    .map((display) => display?.workArea)
    .filter((area) => area
      && typeof area.x === "number"
      && typeof area.y === "number"
      && typeof area.width === "number"
      && typeof area.height === "number");

  if (validAreas.length === 0 || typeof normalized.x !== "number" || typeof normalized.y !== "number") {
    const primary = validAreas[0];
    if (primary) {
      width = Math.max(minWidth, Math.min(width, Math.max(minWidth, Math.round(primary.width))));
      height = Math.max(minHeight, Math.min(height, Math.max(minHeight, Math.round(primary.height))));
    }
    return {
      width,
      height,
      maximized: normalized.maximized,
    };
  }

  const visibleOnDisplay = validAreas.find((area) => {
    const overlapX = Math.min(normalized.x + width, area.x + area.width) - Math.max(normalized.x, area.x);
    const overlapY = Math.min(normalized.y + height, area.y + area.height) - Math.max(normalized.y, area.y);
    return overlapX >= 80 && overlapY >= 40;
  });

  if (!visibleOnDisplay) {
    const primary = validAreas[0];
    return {
      width: Math.max(minWidth, Math.min(width, Math.max(minWidth, Math.round(primary.width)))),
      height: Math.max(minHeight, Math.min(height, Math.max(minHeight, Math.round(primary.height)))),
      maximized: normalized.maximized,
    };
  }

  return {
    width,
    height,
    x: normalized.x,
    y: normalized.y,
    maximized: normalized.maximized,
  };
}

function normalizeWorkspacePath(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[A-Za-z0-9_-]{8,128}$/.test(trimmed)) return trimmed;
  return path.resolve(trimmed);
}

function resolveStartupWorkspace({
  explicitWorkspace,
  projectRoot,
  savedWorkspace,
  registeredWorkspaces = [],
  isDirectory,
}) {
  const checkDir = typeof isDirectory === "function"
    ? isDirectory
    : (candidate) => {
      try {
        return fs.statSync(candidate).isDirectory();
      } catch {
        return false;
      }
    };

  const explicit = normalizeWorkspacePath(explicitWorkspace);
  if (explicit) return explicit;

  const saved = normalizeWorkspacePath(savedWorkspace);
  if (saved && checkDir(saved)) return saved;

  const fallbackRoot = normalizeWorkspacePath(projectRoot) || process.cwd();
  if (checkDir(fallbackRoot)) return fallbackRoot;

  if (Array.isArray(registeredWorkspaces)) {
    for (const candidate of registeredWorkspaces) {
      const resolved = normalizeWorkspacePath(candidate);
      if (resolved && checkDir(resolved)) return resolved;
    }
  }

  return fallbackRoot;
}

function sanitizeRendererState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 128) break;
    if (typeof key !== "string" || !key || key.length > 256) continue;
    if (typeof value !== "string" || value.length > 262_144) continue;
    result[key] = value;
    count += 1;
  }
  return result;
}

function normalizeDesktopState(raw) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const activeWorkspace = normalizeWorkspacePath(input.activeWorkspace) || null;
  return {
    activeWorkspace,
    windowBounds: sanitizeWindowBounds(input.windowBounds),
    embeddedBrowserUrl: sanitizeEmbeddedBrowserUrl(input.embeddedBrowserUrl),
    sessionBrowserUrls: Object.fromEntries(Object.entries(
      input.sessionBrowserUrls && typeof input.sessionBrowserUrls === "object" && !Array.isArray(input.sessionBrowserUrls)
        ? input.sessionBrowserUrls : {},
    ).filter(([key, url]) => key.length > 0 && key.length <= 128 && sanitizeEmbeddedBrowserUrl(url))
      .slice(-200).map(([key, url]) => [key, sanitizeEmbeddedBrowserUrl(url)])),
    rendererState: sanitizeRendererState(input.rendererState),
  };
}

function createDesktopStateStore({ getFilePath }) {
  let cached = null;

  function loadFromDisk() {
    const filePath = getFilePath();
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      cached = normalizeDesktopState(parsed);
    } catch {
      cached = normalizeDesktopState({});
    }
    return {
      ...cached,
      windowBounds: { ...cached.windowBounds },
      rendererState: { ...cached.rendererState },
    };
  }

  function getState() {
    if (!cached) return loadFromDisk();
    return {
      ...cached,
      windowBounds: { ...cached.windowBounds },
      rendererState: { ...cached.rendererState },
    };
  }

  function writeToDisk(next) {
    const filePath = getFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tempPath, filePath);
  }

  function updateState(patch) {
    const current = getState();
    const input = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const next = normalizeDesktopState({
      ...current,
      ...input,
      windowBounds: input.windowBounds && typeof input.windowBounds === "object"
        ? { ...current.windowBounds, ...input.windowBounds }
        : current.windowBounds,
    });
    writeToDisk(next);
    cached = next;
    return getState();
  }

  return {
    getState,
    reload: loadFromDisk,
    updateState,
    setActiveWorkspace(workspacePath) {
      const resolved = normalizeWorkspacePath(workspacePath);
      return updateState({ activeWorkspace: resolved || null });
    },
    setWindowBounds(bounds) {
      return updateState({ windowBounds: bounds });
    },
    setEmbeddedBrowserUrl(url) {
      return updateState({ embeddedBrowserUrl: sanitizeEmbeddedBrowserUrl(url) });
    },
    setRendererState(next) {
      return updateState({ rendererState: sanitizeRendererState(next) });
    },
  };
}

module.exports = {
  DEFAULT_WINDOW_BOUNDS,
  clampWindowBounds,
  createDesktopStateStore,
  normalizeDesktopState,
  resolveStartupWorkspace,
  sanitizeEmbeddedBrowserUrl,
  sanitizeRendererState,
  sanitizeWindowBounds,
};
