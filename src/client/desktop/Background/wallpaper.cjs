const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Readable } = require("node:stream");

const WALLPAPER_MIME = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".webm": "video/webm",
  ".webp": "image/webp",
};
const WALLPAPER_EXTENSIONS = {
  image: ["avif", "gif", "jpeg", "jpg", "png", "webp"],
  video: ["m4v", "mov", "mp4", "webm"],
};
const WALLPAPER_KINDS = ["image", "video"];
const WALLPAPER_MAX_ITEMS = 24;

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function cleanFileName(value) {
  if (typeof value !== "string") return "";
  const name = path.basename(value.trim());
  if (name === "." || name === "..") return "";
  return name;
}

function normalizeWallpaper(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const items = [];
  const seen = new Set();
  for (const candidate of Array.isArray(raw.items) ? raw.items : []) {
    if (!candidate || typeof candidate !== "object") continue;
    const fileName = cleanFileName(candidate.fileName);
    if (!WALLPAPER_KINDS.includes(candidate.kind) || !fileName || seen.has(fileName)) continue;
    if (items.length >= WALLPAPER_MAX_ITEMS) break;
    seen.add(fileName);
    items.push({ kind: candidate.kind, fileName });
  }
  if (items.length === 0) return null;

  const requested = cleanFileName(raw.active);
  const active = items.some((item) => item.fileName === requested)
    ? requested
    : items[0].fileName;
  const carousel = raw.carousel && typeof raw.carousel === "object" ? raw.carousel : {};
  return {
    items,
    active,
    enabled: raw.enabled !== false,
    opacity: clamp(raw.opacity, 0.05, 1, 1),
    brightness: clamp(raw.brightness, 0.2, 2, 1),
    blur: clamp(raw.blur, 0, 40, 0),
    uiOpacity: clamp(raw.uiOpacity, 0.2, 1, 0.72),
    videoSound: raw.videoSound === true,
    carousel: {
      enabled: carousel.enabled === true,
      intervalSec: Math.round(clamp(carousel.intervalSec, 5, 3600, 60)),
    },
  };
}

function wallpaperFile(directory, fileName) {
  const cleanName = cleanFileName(fileName);
  if (!cleanName) return "";
  return path.join(directory, cleanName);
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? "").trim());
  if (!match) return null;
  if (!match[1] && !match[2]) return "invalid";

  const suffixLength = match[1] ? null : Number(match[2]);
  const start = suffixLength === null ? Number(match[1]) : Math.max(0, size - suffixLength);
  const end = match[2] && match[1] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= size || start > end) {
    return "invalid";
  }
  return { start, end };
}

function safeWallpaperPath(directory, fileName) {
  const target = wallpaperFile(directory, fileName);
  if (!target) return "";
  const root = fs.realpathSync(directory);
  const realTarget = fs.realpathSync(target);
  if (!realTarget.startsWith(`${root}${path.sep}`)) return "";
  return realTarget;
}

function wallpaperResponse({ directory, request }) {
  const cors = { "access-control-allow-origin": "*" };
  try {
    const url = new URL(request.url);
    if (url.hostname !== "wallpaper") {
      return new Response("Not found", { status: 404, headers: cors });
    }
    const fileName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    const file = safeWallpaperPath(directory, fileName);
    if (!file) return new Response("Not found", { status: 404, headers: cors });

    const stat = fs.statSync(file);
    if (!stat.isFile()) return new Response("Not found", { status: 404, headers: cors });
    const type = WALLPAPER_MIME[path.extname(file).toLowerCase()]
      ?? "application/octet-stream";
    const range = parseRange(request.headers.get("range"), stat.size);
    if (range === "invalid") {
      return new Response(null, {
        status: 416,
        headers: {
          "accept-ranges": "bytes",
          "content-range": `bytes */${stat.size}`,
          ...cors,
        },
      });
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? stat.size - 1;
    const headers = {
      "accept-ranges": "bytes",
      "cache-control": "no-store",
      "content-length": String(end - start + 1),
      "content-type": type,
      ...cors,
    };
    if (range) headers["content-range"] = `bytes ${start}-${end}/${stat.size}`;
    return new Response(
      Readable.toWeb(fs.createReadStream(file, { start, end })),
      { status: range ? 206 : 200, headers },
    );
  } catch {
    return new Response("Not found", { status: 404, headers: cors });
  }
}

function registerWallpaperProtocol({ protocol, directory }) {
  protocol.handle("vibe-media", (request) => wallpaperResponse({ directory, request }));
}

function readWallpaperSettings(settingsPath) {
  try {
    return normalizeWallpaper(JSON.parse(fs.readFileSync(settingsPath, "utf8")));
  } catch {
    return null;
  }
}

async function writeWallpaperSettings(settingsPath, settings) {
  const normalized = normalizeWallpaper(settings);
  await fs.promises.mkdir(path.dirname(settingsPath), { recursive: true });
  const temporaryPath = `${settingsPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(temporaryPath, JSON.stringify(normalized, null, 2), "utf8");
    await fs.promises.rename(temporaryPath, settingsPath);
  } catch (error) {
    await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return normalized;
}

async function importWallpapers({ directory, sourcePaths, kind, current }) {
  if (!WALLPAPER_KINDS.includes(kind)) throw new TypeError("Wallpaper kind is invalid.");
  const normalized = normalizeWallpaper(current);
  const items = [...(normalized?.items ?? [])];
  await fs.promises.mkdir(directory, { recursive: true });

  let imported = 0;
  for (const sourcePath of sourcePaths) {
    if (items.length >= WALLPAPER_MAX_ITEMS) break;
    const extension = path.extname(sourcePath).slice(1).toLowerCase();
    if (!WALLPAPER_EXTENSIONS[kind].includes(extension)) continue;
    const fileName = `wallpaper-${randomUUID()}.${extension}`;
    await fs.promises.copyFile(sourcePath, path.join(directory, fileName));
    items.push({ kind, fileName });
    imported += 1;
  }
  if (imported === 0) return { imported: 0, wallpaper: normalized };

  return {
    imported,
    wallpaper: normalizeWallpaper({
      ...normalized,
      items,
      active: items.at(-1).fileName,
      enabled: true,
    }),
  };
}

async function removeWallpaper({ directory, fileName, current }) {
  const normalized = normalizeWallpaper(current);
  const target = cleanFileName(fileName);
  if (!normalized || !target) return normalized;
  const items = normalized.items.filter((item) => item.fileName !== target);
  if (items.length === normalized.items.length) return normalized;

  await fs.promises.rm(wallpaperFile(directory, target), { force: true });
  return normalizeWallpaper({
    ...normalized,
    items,
    active: normalized.active === target ? items[0]?.fileName : normalized.active,
  });
}

module.exports = {
  WALLPAPER_EXTENSIONS,
  WALLPAPER_MAX_ITEMS,
  importWallpapers,
  normalizeWallpaper,
  readWallpaperSettings,
  registerWallpaperProtocol,
  removeWallpaper,
  wallpaperFile,
  wallpaperResponse,
  writeWallpaperSettings,
};
