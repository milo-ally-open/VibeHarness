function clampBrowserPageZoom(rawZoom) {
  const numeric = Number(rawZoom);
  if (!Number.isFinite(numeric) || numeric <= 0) return 1;
  return Number(Math.min(1.5, Math.max(0.5, numeric)).toFixed(2));
}

function computeEmbeddedBrowserViewBounds(bounds, zoomFactor = 1, contentSize = null) {
  if (!bounds || typeof bounds.x !== "number" || typeof bounds.y !== "number"
    || typeof bounds.width !== "number" || typeof bounds.height !== "number") {
    return null;
  }
  const zoom = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  if (bounds.width * zoom <= 10 || bounds.height * zoom <= 10) {
    return null;
  }
  let x = Math.round(bounds.x * zoom);
  let y = Math.round(bounds.y * zoom);
  let width = Math.max(1, Math.round(bounds.width * zoom));
  let height = Math.max(1, Math.round(bounds.height * zoom));
  if (Array.isArray(contentSize) && contentSize.length >= 2) {
    const contentWidth = Math.max(0, Math.floor(Number(contentSize[0]) || 0));
    const contentHeight = Math.max(0, Math.floor(Number(contentSize[1]) || 0));
    if (contentWidth <= 10 || contentHeight <= 10) return null;
    x = Math.max(0, Math.min(x, contentWidth - 1));
    y = Math.max(0, Math.min(y, contentHeight - 1));
    width = Math.max(1, Math.min(width, contentWidth - x));
    height = Math.max(1, Math.min(height, contentHeight - y));
    if (width <= 10 || height <= 10) return null;
  }
  return { x, y, width, height };
}

module.exports = {
  clampBrowserPageZoom,
  computeEmbeddedBrowserViewBounds,
};
