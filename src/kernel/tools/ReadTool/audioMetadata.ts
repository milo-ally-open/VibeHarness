import { stat } from "node:fs/promises";
import { defaultVideoProcessRunner, ffprobePath, type ProcessRunner } from "../VideoTool/video.js";

/** Inspect local audio without sending its contents to a remote service. */
export async function readAudioMetadata(file: string, signal?: AbortSignal, runner: ProcessRunner = defaultVideoProcessRunner): Promise<string> {
  const info = await stat(file);
  if (!info.isFile() || info.size > 4 * 1024 ** 3) throw new Error("Audio must be a regular file no larger than 4 GiB.");
  const result = await runner(ffprobePath(), [
    "-v", "error", "-protocol_whitelist", "file,crypto,data", "-show_entries",
    "format=duration,format_name:stream=codec_type,codec_name,sample_rate,channels,duration", "-of", "json", file,
  ], signal);
  if (result.status !== 0) throw new Error("Cannot inspect audio. Install ffprobe or set VIBEHARNESS_FFPROBE to its executable path.");
  let data: { format?: Record<string, unknown>; streams?: Array<Record<string, unknown>> };
  try { data = JSON.parse(result.stdout); } catch { throw new Error("ffprobe returned invalid audio metadata."); }
  const streams = Array.isArray(data.streams) ? data.streams.filter((stream) => stream.codec_type === "audio") : [];
  if (!streams.length) throw new Error("No audio stream was found.");
  return `Audio metadata (${info.size} bytes):\n${JSON.stringify({ format: data.format, streams }, null, 2)}\n`
    + "Audio samples are not transcribed by this tool. Use an available transcription tool to inspect speech.";
}
