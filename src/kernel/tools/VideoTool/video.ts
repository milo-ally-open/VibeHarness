import { spawn } from "node:child_process";
import { childProcessEnvironment } from "../../platform/childEnvironment.js";
import { readFile, rm, mkdir, mkdtemp, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { resolveGlobalAppTempRoot } from "../../platform/storagePaths.js";

export const STORYBOARD_FRAMES = 9;
export const MAX_VIDEO_FRAMES = 4;

const TILE_EDGE = 512;
const FRAME_EDGE = 2_048;
const RUN_TIMEOUT_MS = 120_000;
const MAX_VIDEO_BYTES = 4 * 1024 ** 3;

export type VideoMeta = {
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly fps?: number;
  readonly hasAudio: boolean;
  readonly bytes: number;
  readonly videoCodec?: string;
};

export type VideoImage = {
  readonly data: string;
  readonly mimeType: "image/jpeg";
  readonly label?: string;
};

export type VideoResult =
  | {
      readonly ok: true;
      readonly output: string;
      readonly images?: readonly VideoImage[];
      readonly meta: VideoMeta;
    }
  | { readonly ok: false; readonly output: string };

export type ProcessResult = {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

export type ProcessRunner = (
  command: string,
  args: readonly string[],
  signal?: AbortSignal,
) => Promise<ProcessResult>;

export function ffmpegPath(): string {
  return process.env.VIBEHARNESS_FFMPEG?.trim() || "ffmpeg";
}

export function ffprobePath(): string {
  const configured = process.env.VIBEHARNESS_FFPROBE?.trim();
  if (configured) return configured;
  const ffmpeg = ffmpegPath();
  if (ffmpeg === "ffmpeg") return "ffprobe";
  return join(dirname(ffmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
}

export const defaultVideoProcessRunner: ProcessRunner = (command, args, signal) => new Promise((resolve) => {
  let stdout = "";
  let stderr = "";
  let settled = false;
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(command, [...args], {
      env: childProcessEnvironment(),
      windowsHide: true,
      signal,
    });
  } catch (error) {
    resolve({ status: null, stdout, stderr: errorMessage(error) });
    return;
  }

  const finish = (result: ProcessResult): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(result);
  };
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    finish({ status: null, stdout, stderr: `${stderr}\n[timeout after ${RUN_TIMEOUT_MS}ms]` });
  }, RUN_TIMEOUT_MS);

  child.stdout?.on("data", (chunk: Buffer) => {
    stdout = (stdout + chunk.toString("utf8")).slice(-200_000);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-20_000);
  });
  child.on("error", (error) => finish({ status: null, stdout, stderr: error.message }));
  child.on("close", (status) => finish({ status, stdout, stderr }));
});

export function parseTimestamp(value: string): number | undefined {
  const text = value.trim();
  if (!text) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  const parts = text.split(":").map((part) => part.trim());
  if (parts.length < 2 || parts.length > 3) return undefined;
  const seconds = Number(parts.at(-1));
  const minutes = Number(parts.at(-2));
  const hours = parts.length === 3 ? Number(parts[0]) : 0;
  if (![hours, minutes, seconds].every((part) => Number.isFinite(part) && part >= 0)) {
    return undefined;
  }
  return hours * 3600 + minutes * 60 + seconds;
}

export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = (total % 60).toFixed(1).padStart(4, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${remainder}`
    : `${String(minutes + hours * 60).padStart(2, "0")}:${remainder}`;
}

export function parseFfprobeJson(raw: string, bytes: number): VideoMeta | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const streams = Array.isArray(parsed.streams) ? parsed.streams.filter(isRecord) : [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video) return undefined;
  const format = isRecord(parsed.format) ? parsed.format : {};
  const duration = Number(format.duration ?? 0);
  const frameRate = String(video.avg_frame_rate ?? video.r_frame_rate ?? "");
  const [numerator, denominator] = frameRate.split("/").map(Number);
  const fps = numerator !== undefined && denominator !== undefined && denominator > 0
    ? numerator / denominator
    : Number.NaN;
  return {
    durationSeconds: Number.isFinite(duration) ? Math.max(0, duration) : 0,
    width: safeDimension(video.width),
    height: safeDimension(video.height),
    ...(Number.isFinite(fps) && fps > 0 ? { fps: Number(fps.toFixed(2)) } : {}),
    hasAudio: streams.some((stream) => stream.codec_type === "audio"),
    bytes,
    ...(typeof video.codec_name === "string" ? { videoCodec: video.codec_name } : {}),
  };
}

export async function inspectVideo(
  file: string,
  mode: "meta" | "storyboard" | "frames" | "samples",
  options: {
    readonly start?: string;
    readonly end?: string;
    readonly timestamps?: readonly string[];
    readonly maxFrames?: number;
    readonly signal?: AbortSignal;
    readonly runner?: ProcessRunner;
  } = {},
): Promise<VideoResult> {
  const runner = options.runner ?? defaultVideoProcessRunner;
  const maxFrames = options.maxFrames ?? MAX_VIDEO_FRAMES;
  if (!Number.isSafeInteger(maxFrames) || maxFrames < 1 || maxFrames > MAX_VIDEO_FRAMES) {
    return { ok: false, output: `The exact-frame limit must be between 1 and ${MAX_VIDEO_FRAMES}.` };
  }
  if (mode === "frames") {
    const timestamps = options.timestamps ?? [];
    if (timestamps.length === 0) {
      return { ok: false, output: "frames mode requires a non-empty timestamps array." };
    }
    if (timestamps.length > maxFrames) {
      return { ok: false, output: `At most ${maxFrames} frames per call. Use mode="storyboard" for an overview.` };
    }
    const invalidTimestamp = timestamps.find((timestamp) => parseTimestamp(timestamp) === undefined);
    if (invalidTimestamp !== undefined) {
      return { ok: false, output: `Invalid timestamp: ${invalidTimestamp}` };
    }
  }
  if (mode === "storyboard") {
    if (options.start !== undefined && parseTimestamp(options.start) === undefined) {
      return { ok: false, output: `Invalid start timestamp: ${options.start}` };
    }
    if (options.end !== undefined && parseTimestamp(options.end) === undefined) {
      return { ok: false, output: `Invalid end timestamp: ${options.end}` };
    }
  }
  const probed = await probe(file, runner, options.signal);
  if (!probed.ok) return probed;
  const { meta } = probed;

  if (mode === "meta") {
    return {
      ok: true,
      meta,
      output: `${describeMeta(file, meta)}\nUse mode="storyboard" for 9 evenly spaced frames, or mode="frames" with up to ${options.maxFrames ?? MAX_VIDEO_FRAMES} timestamps for detail.`,
    };
  }

  if (mode === "storyboard") {
    return renderStoryboard(file, meta, options.start, options.end, runner, options.signal);
  }
  if (mode === "samples") return renderSamples(file, meta, runner, options.signal, maxFrames);
  return renderFrames(
    file,
    meta,
    options.timestamps ?? [],
    maxFrames,
    runner,
    options.signal,
  );
}

/** Decode a short overview in one ffmpeg process. */
async function renderSamples(file: string, meta: VideoMeta, runner: ProcessRunner, signal: AbortSignal | undefined, count: number): Promise<VideoResult> {
  const duration = Math.max(0.1, meta.durationSeconds);
  // Seeking avoids decoding an entire long video just to obtain a few samples.
  if (duration > 30) {
    const timestamps = Array.from({ length: count }, (_, index) => String(duration * (index + 0.5) / count));
    return renderFrames(file, meta, timestamps, count, runner, signal);
  }
  return withTempDir(async (directory) => {
    const result = await runner(ffmpegPath(), [
      "-v", "error", "-y", "-protocol_whitelist", "file,crypto,data", "-i", file, "-an",
      "-vf", `fps=${(count / duration).toFixed(6)},scale=1024:1024:force_original_aspect_ratio=decrease`,
      "-frames:v", String(count), "-q:v", "3", join(directory, "frame-%d.jpg"),
    ], signal);
    signal?.throwIfAborted();
    if (result.status !== 0) return { ok: false as const, output: `ffmpeg could not sample video: ${result.stderr.slice(0, 400)}` };
    const images: VideoImage[] = [];
    const lines = [describeMeta(file, meta)];
    for (let index = 0; index < count; index += 1) {
      const image = await readJpeg(join(directory, `frame-${index + 1}.jpg`));
      if (!image) continue;
      const label = `Video frame ${index + 1} (~${formatTimestamp(duration * (index + 0.5) / count)})`;
      images.push({ ...image, label }); lines.push(label);
    }
    return images.length ? { ok: true as const, meta, output: lines.join("\n"), images }
      : { ok: false as const, output: "ffmpeg returned no video frames." };
  });
}

async function probe(
  file: string,
  runner: ProcessRunner,
  signal?: AbortSignal,
): Promise<{ readonly ok: true; readonly meta: VideoMeta } | { readonly ok: false; readonly output: string }> {
  const metadata = await stat(file).catch(() => undefined);
  if (!metadata?.isFile()) return { ok: false, output: "The selected path is not a regular video file." };
  if (metadata.size > MAX_VIDEO_BYTES) {
    return { ok: false, output: `Video exceeds the ${formatBytes(MAX_VIDEO_BYTES)} limit.` };
  }
  if (!(await hasFfmpeg(runner, signal))) {
    return {
      ok: false,
      output: "ffmpeg was not found. Install ffmpeg and add it to PATH, or set VIBEHARNESS_FFMPEG to its executable path.",
    };
  }
  const result = await runner(ffprobePath(), [
    "-v", "error", "-protocol_whitelist", "file,crypto,data", "-print_format", "json", "-show_format", "-show_streams", file,
  ], signal);
  const meta = result.status === 0 ? parseFfprobeJson(result.stdout, metadata.size) : undefined;
  if (!meta) {
    return {
      ok: false,
      output: `Could not inspect this video: ${(result.stderr || "no video stream found").trim().slice(0, 400)}`,
    };
  }
  return { ok: true, meta };
}

async function hasFfmpeg(runner: ProcessRunner, signal?: AbortSignal): Promise<boolean> {
  const result = await runner(ffmpegPath(), ["-version"], signal);
  return result.status === 0;
}

async function renderStoryboard(
  file: string,
  meta: VideoMeta,
  startText: string | undefined,
  endText: string | undefined,
  runner: ProcessRunner,
  signal?: AbortSignal,
): Promise<VideoResult> {
  const start = startText ? parseTimestamp(startText) : 0;
  if (start === undefined) return { ok: false, output: `Invalid start timestamp: ${startText}` };
  const end = endText ? parseTimestamp(endText) : meta.durationSeconds;
  if (end === undefined) return { ok: false, output: `Invalid end timestamp: ${endText}` };
  if (end <= start) {
    return { ok: false, output: `The video range must end after ${formatTimestamp(start)}.` };
  }
  const span = Math.min(end, meta.durationSeconds || end) - start;
  if (span <= 0) return { ok: false, output: "The requested range is outside the video." };
  const rate = STORYBOARD_FRAMES / Math.max(0.1, span);
  const filter = `fps=${rate.toFixed(6)},scale=${TILE_EDGE}:-1,tile=3x3`;

  return withTempDir(async (directory) => {
    const output = join(directory, "storyboard.jpg");
    const result = await runner(ffmpegPath(), [
      "-v", "error", "-y", "-ss", String(start), "-t", String(span), "-protocol_whitelist", "file,crypto,data", "-i", file,
      "-an", "-vf", filter, "-frames:v", "1", "-q:v", "3", output,
    ], signal);
    const image = result.status === 0 ? await readJpeg(output) : undefined;
    if (!image) {
      return {
        ok: false as const,
        output: `ffmpeg could not render a storyboard: ${(result.stderr || "no image output").trim().slice(0, 400)}`,
      };
    }
    const lines = [
      `${describeMeta(file, meta)} — 9 frames from ${formatTimestamp(start)} to ${formatTimestamp(start + span)} in a 3x3 contact sheet (left to right, top to bottom).`,
      ...Array.from({ length: STORYBOARD_FRAMES }, (_, index) => {
        const timestamp = start + (span * (index + 0.5)) / STORYBOARD_FRAMES;
        return `frame ${index + 1} = ${formatTimestamp(timestamp)}`;
      }),
    ];
    return { ok: true as const, meta, output: lines.join("\n"), images: [image] };
  });
}

async function renderFrames(
  file: string,
  meta: VideoMeta,
  timestampTexts: readonly string[],
  maxFrames: number,
  runner: ProcessRunner,
  signal?: AbortSignal,
): Promise<VideoResult> {
  if (timestampTexts.length === 0) {
    return { ok: false, output: "frames mode requires a non-empty timestamps array." };
  }
  if (timestampTexts.length > maxFrames) {
    return { ok: false, output: `At most ${maxFrames} frames per call. Use mode="storyboard" for an overview.` };
  }
  const timestamps = timestampTexts.map(parseTimestamp);
  const invalid = timestamps.findIndex((timestamp) => timestamp === undefined);
  if (invalid >= 0) return { ok: false, output: `Invalid timestamp: ${timestampTexts[invalid]}` };
  const seconds = timestamps as number[];
  const beyond = seconds.find((value) => meta.durationSeconds > 0 && value > meta.durationSeconds);
  if (beyond !== undefined) {
    return { ok: false, output: `${formatTimestamp(beyond)} is past the end of the video (${formatTimestamp(meta.durationSeconds)}).` };
  }

  return withTempDir(async (directory) => {
    // Seek independently for long videos, with a small decoder concurrency cap.
    // Store results by index so completion order never changes the labels.
    const results = new Array<{ image?: VideoImage; error?: string }>(seconds.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(2, seconds.length) }, async () => {
      while (next < seconds.length && !signal?.aborted) {
        const index = next++;
        const timestamp = seconds[index]!;
        const output = join(directory, `frame-${index + 1}.jpg`);
        const result = await runner(ffmpegPath(), [
          "-v", "error", "-y", "-ss", String(timestamp), "-threads", "2", "-protocol_whitelist", "file,crypto,data", "-i", file, "-an",
          "-vf", `scale=${FRAME_EDGE}:${FRAME_EDGE}:force_original_aspect_ratio=decrease`,
          "-frames:v", "1", "-q:v", "2", output,
        ], signal);
        const image = result.status === 0 ? await readJpeg(output) : undefined;
        results[index] = image ? { image } : { error: (result.stderr || "no output").trim().slice(0, 200) };
      }
    }));
    if (signal?.aborted) return { ok: false as const, output: "Video inspection was cancelled." };
    const images: VideoImage[] = [];
    const lines = [`${describeMeta(file, meta)} — ${seconds.length} frame(s), max edge ${FRAME_EDGE}px.`];
    for (const [index, timestamp] of seconds.entries()) {
      const { image, error } = results[index] ?? {};
      if (!image) {
        lines.push(`frame ${index + 1} = ${formatTimestamp(timestamp)} — FAILED: ${error ?? "no output"}`);
        continue;
      }
      images.push({ ...image, label: `Video frame ${index + 1} (${formatTimestamp(timestamp)})` });
      lines.push(`frame ${index + 1} = ${formatTimestamp(timestamp)}`);
    }
    if (images.length === 0) return { ok: false as const, output: lines.join("\n") };
    return { ok: true as const, meta, output: lines.join("\n"), images };
  });
}

async function readJpeg(file: string): Promise<VideoImage | undefined> {
  try {
    const data = await readFile(file);
    if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff || data.length > 16 * 1024 * 1024) {
      return undefined;
    }
    return { data: data.toString("base64"), mimeType: "image/jpeg" };
  } catch {
    return undefined;
  }
}

async function withTempDir<T>(task: (directory: string) => Promise<T>): Promise<T> {
  const root = resolveGlobalAppTempRoot();
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "video-"));
  try {
    return await task(directory);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}

function describeMeta(file: string, meta: VideoMeta): string {
  const details = [
    formatTimestamp(meta.durationSeconds), `${meta.width}x${meta.height}`,
    ...(meta.fps ? [`${meta.fps}fps`] : []), `audio: ${meta.hasAudio ? "yes" : "no"}`,
    formatBytes(meta.bytes), ...(meta.videoCodec ? [meta.videoCodec] : []),
  ];
  return `Video: ${basename(file)} (${details.join(", ")})`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)}GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

function safeDimension(value: unknown): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
