const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Readable } = require("node:stream");

const NOTIFICATION_SOUND_MIME = {
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".wav": "audio/wav",
  ".webm": "audio/webm",
};

const NOTIFICATION_SOUND_EXTENSIONS = ["wav", "mp3", "ogg", "m4a", "aac", "flac", "opus", "webm"];

const DEFAULT_NOTIFICATION_SOUND_SETTINGS = Object.freeze({
  enabled: true,
  mode: "default",
  customFileName: null,
  customDisplayName: null,
  volume: 0.72,
});

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function cleanFileName(value) {
  if (typeof value !== "string") return "";
  const name = path.basename(value.trim());
  if (!name || name === "." || name === "..") return "";
  return name;
}

function cleanDisplayName(value) {
  if (typeof value !== "string") return null;
  const trimmed = path.basename(value.trim());
  if (!trimmed || trimmed === "." || trimmed === "..") return null;
  return trimmed.slice(0, 180);
}

function normalizeNotificationSoundSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  }
  const customFileName = cleanFileName(raw.customFileName) || null;
  const requestedMode = raw.mode === "custom" ? "custom" : "default";
  const mode = requestedMode === "custom" && customFileName ? "custom" : "default";
  const customDisplayName = customFileName
    ? (cleanDisplayName(raw.customDisplayName) ?? customFileName)
    : null;

  return {
    enabled: raw.enabled !== false,
    mode,
    customFileName,
    customDisplayName,
    volume: Number(clamp(raw.volume, 0, 1, DEFAULT_NOTIFICATION_SOUND_SETTINGS.volume).toFixed(2)),
  };
}

function notificationSoundFile(directory, fileName) {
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

function safeSoundPath(directory, fileName) {
  const target = notificationSoundFile(directory, fileName);
  if (!target) return "";
  const root = fs.realpathSync(directory);
  const realTarget = fs.realpathSync(target);
  if (!realTarget.startsWith(`${root}${path.sep}`)) return "";
  return realTarget;
}

function notificationSoundResponse({ directory, request }) {
  const cors = { "access-control-allow-origin": "*" };
  try {
    const url = new URL(request.url);
    if (url.hostname !== "notification-sound") {
      return new Response("Not found", { status: 404, headers: cors });
    }
    const fileName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    const file = safeSoundPath(directory, fileName);
    if (!file) return new Response("Not found", { status: 404, headers: cors });

    const stat = fs.statSync(file);
    if (!stat.isFile()) return new Response("Not found", { status: 404, headers: cors });
    const type = NOTIFICATION_SOUND_MIME[path.extname(file).toLowerCase()]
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

function readNotificationSoundSettings(settingsPath) {
  try {
    return normalizeNotificationSoundSettings(JSON.parse(fs.readFileSync(settingsPath, "utf8")));
  } catch {
    return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  }
}

async function writeNotificationSoundSettings(settingsPath, settings) {
  const normalized = normalizeNotificationSoundSettings(settings);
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

async function removeStoredSoundFile(directory, fileName) {
  const target = notificationSoundFile(directory, fileName);
  if (!target) return;
  await fs.promises.rm(target, { force: true }).catch(() => undefined);
}

async function importNotificationSound({ directory, sourcePath, current }) {
  if (typeof sourcePath !== "string" || !sourcePath.trim()) {
    throw new TypeError("A notification audio file path is required.");
  }
  const extension = path.extname(sourcePath).slice(1).toLowerCase();
  if (!NOTIFICATION_SOUND_EXTENSIONS.includes(extension)) {
    throw new Error(`Unsupported audio format '.${extension}'.`);
  }

  const normalized = normalizeNotificationSoundSettings(current);
  await fs.promises.mkdir(directory, { recursive: true });

  const fileName = `sound-${randomUUID()}.${extension}`;
  await fs.promises.copyFile(sourcePath, path.join(directory, fileName));
  if (normalized.customFileName && normalized.customFileName !== fileName) {
    await removeStoredSoundFile(directory, normalized.customFileName);
  }

  return normalizeNotificationSoundSettings({
    ...normalized,
    enabled: true,
    mode: "custom",
    customFileName: fileName,
    customDisplayName: path.basename(sourcePath),
  });
}

async function resetNotificationSound({ directory, current }) {
  const normalized = normalizeNotificationSoundSettings(current);
  if (normalized.customFileName) {
    await removeStoredSoundFile(directory, normalized.customFileName);
  }
  return normalizeNotificationSoundSettings({
    ...normalized,
    mode: "default",
    customFileName: null,
    customDisplayName: null,
  });
}

module.exports = {
  DEFAULT_NOTIFICATION_SOUND_SETTINGS,
  NOTIFICATION_SOUND_EXTENSIONS,
  importNotificationSound,
  normalizeNotificationSoundSettings,
  notificationSoundFile,
  notificationSoundResponse,
  readNotificationSoundSettings,
  resetNotificationSound,
  writeNotificationSoundSettings,
};
