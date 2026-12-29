import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRuntime,
  createToolCatalog,
  definePlugin,
  ModelProviderToken,
  ToolCatalogToken,
  type ModelProvider,
} from "@vibeharness/sdk";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import {
  VideoProcessRunnerToken,
  videoTool,
} from "./videoTool.js";
import { SessionAccessPolicyToken } from "../../workspace/Folders/workspaceFolders.js";
import {
  inspectVideo,
  parseFfprobeJson,
  parseTimestamp,
  STORYBOARD_FRAMES,
  type ProcessRunner,
} from "./video.js";

const roots: string[] = [];
const videoInfo = JSON.stringify({
  streams: [
    { codec_type: "video", codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "30000/1001" },
    { codec_type: "audio", codec_name: "aac" },
  ],
  format: { duration: "133.5" },
});
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function fakeRunner(options: { ffmpeg?: boolean; failRender?: boolean; duration?: number } = {}): ProcessRunner & {
  readonly calls: Array<{ command: string; args: readonly string[] }>;
} {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const runner: ProcessRunner = async (command, args) => {
    calls.push({ command, args });
    if (args.includes("-version")) {
      return options.ffmpeg === false
        ? { status: null, stdout: "", stderr: "spawn ffmpeg ENOENT" }
        : { status: 0, stdout: "ffmpeg version test", stderr: "" };
    }
    if (args.includes("-print_format")) {
      return { status: 0, stdout: options.duration === undefined ? videoInfo : videoInfo.replace("133.5", String(options.duration)), stderr: "" };
    }
    if (options.failRender) return { status: 1, stdout: "", stderr: "decode failed" };
    const output = args.at(-1)!;
    if (output.includes("%d")) {
      for (let index = 1; index <= 4; index++) await writeFile(output.replace("%d", String(index)), jpeg);
    } else await writeFile(output, jpeg);
    return { status: 0, stdout: "", stderr: "" };
  };
  return Object.assign(runner, { calls });
}

async function startVideoRuntime(options: { vision?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-video-test-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(workspaceRoot, "agent-source");
  await mkdir(protectedRoot, { recursive: true });
  const model = {
    id: "video-test-model",
    displayName: "Video Test Model",
    provider: "openai",
    vision: options.vision ?? true,
  };
  const provider: ModelProvider = {
    id: "video-test-provider",
    async listModels() { return [model]; },
    async resolveModel(modelId) {
      if (modelId !== model.id) throw new Error("Unknown model.");
      return model;
    },
    async *generate() { yield { type: "done" }; },
  };
  const runner = fakeRunner();
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "video-test.provider",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => {
          context.provide(ModelProviderToken, provider);
        }),
      },
      {
        plugin: definePlugin({
          name: "video-test.runner",
          version: "1",
          provides: [VideoProcessRunnerToken],
        }, (context) => {
          context.provide(VideoProcessRunnerToken, runner);
        }),
      },
      { plugin: createToolCatalog({ name: "video-test.catalog", version: "1" }) },
      { plugin: videoTool, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return { runtime, workspaceRoot, protectedRoot, runner };
}

test("timestamp and ffprobe parsing handles common formats and malformed metadata", () => {
  expect(parseTimestamp("90.5")).toBe(90.5);
  expect(parseTimestamp("1:20.5")).toBe(80.5);
  expect(parseTimestamp("00:01:30")).toBe(90);
  expect(parseTimestamp("1:2:3:4")).toBeUndefined();
  expect(parseFfprobeJson(videoInfo, 2048)).toMatchObject({
    durationSeconds: 133.5,
    width: 1920,
    height: 1080,
    fps: 29.97,
    hasAudio: true,
    bytes: 2048,
  });
  expect(parseFfprobeJson("not json", 1)).toBeUndefined();
  expect(parseFfprobeJson(JSON.stringify({ streams: [{ codec_type: "audio" }] }), 1)).toBeUndefined();
});

test("video meta mode reports metadata without rendering image frames", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-video-file-"));
  roots.push(root);
  const file = join(root, "clip.mp4");
  await writeFile(file, Buffer.alloc(2048));
  const runner = fakeRunner();

  const result = await inspectVideo(file, "meta", { runner });

  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.meta.durationSeconds).toBe(133.5);
    expect(result.images).toBeUndefined();
    expect(result.output).toContain("1920x1080");
  }
  expect(runner.calls.some((call) => call.args.includes("-vf"))).toBe(false);
});

test("storyboard renders nine evenly sampled frames in one 3x3 contact sheet", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-video-file-"));
  roots.push(root);
  const file = join(root, "clip.mp4");
  await writeFile(file, Buffer.alloc(2048));
  const runner = fakeRunner();

  const result = await inspectVideo(file, "storyboard", { runner });

  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.images).toHaveLength(1);
    expect(result.output).toContain("3x3 contact sheet");
    for (let frame = 1; frame <= STORYBOARD_FRAMES; frame += 1) {
      expect(result.output).toContain(`frame ${frame} = `);
    }
  }
  const filters = runner.calls.filter((call) => call.args.includes("-vf"));
  expect(filters).toHaveLength(1);
  const filterIndex = filters[0]?.args.indexOf("-vf") ?? -1;
  expect(filterIndex >= 0 ? filters[0]?.args[filterIndex + 1] : undefined)
    .toMatch(/^fps=[\d.]+,scale=512:-1,tile=3x3$/);
});

test("samples return individually labeled frames with a single decode", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-video-file-"));
  roots.push(root);
  const file = join(root, "clip.mp4");
  await writeFile(file, Buffer.alloc(2048));
  const runner = fakeRunner({ duration: 12 });
  const result = await inspectVideo(file, "samples", { runner });
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.images).toHaveLength(4);
    expect(result.images?.map((image) => image.label)).toEqual([
      expect.stringContaining("Video frame 1"), expect.stringContaining("Video frame 2"),
      expect.stringContaining("Video frame 3"), expect.stringContaining("Video frame 4"),
    ]);
  }
  expect(runner.calls.filter((call) => call.args.includes("-vf"))).toHaveLength(1);
});

test("sample extraction respects the remaining visual budget", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-video-file-"));
  roots.push(root);
  const file = join(root, "clip.mp4");
  await writeFile(file, Buffer.alloc(2048));
  const runner = fakeRunner({ duration: 12 });
  const result = await inspectVideo(file, "samples", { runner, maxFrames: 2 });
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.images).toHaveLength(2);
  const args = runner.calls.find((call) => call.args.includes("-vf"))?.args ?? [];
  expect(args[args.indexOf("-frames:v") + 1]).toBe("2");
});

test("exact timestamp frames are bounded, attached, and leave no temporary output", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-video-file-"));
  roots.push(root);
  const file = join(root, "clip.mp4");
  await writeFile(file, Buffer.alloc(2048));
  const runner = fakeRunner();
  const outputPaths: string[] = [];
  const trackingRunner: ProcessRunner = async (command, args, signal) => {
    const result = await runner(command, args, signal);
    if (args.includes("-vf")) outputPaths.push(args.at(-1)!);
    return result;
  };

  const result = await inspectVideo(file, "frames", {
    timestamps: ["00:03", "1:20.5"],
    runner: trackingRunner,
  });

  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.images).toHaveLength(2);
    expect(result.images?.[0]).toEqual({ data: jpeg.toString("base64"), mimeType: "image/jpeg", label: "Video frame 1 (00:03.0)" });
    expect(result.output).toContain("frame 2 = 01:20.5");
  }
  expect(outputPaths).toHaveLength(2);
  for (const path of outputPaths) {
    await expect(readFile(path)).rejects.toThrow();
  }
});

test("independent video seeks use at most two decoders and preserve timestamp order", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-video-file-"));
  roots.push(root);
  const file = join(root, "clip.mp4");
  await writeFile(file, Buffer.alloc(2048));
  const base = fakeRunner();
  let active = 0;
  let peak = 0;
  const runner: ProcessRunner = async (command, args, signal) => {
    if (!args.includes("-vf")) return base(command, args, signal);
    peak = Math.max(peak, ++active);
    try {
      await new Promise((resolve) => setTimeout(resolve, args.includes("3") ? 25 : 5));
      return await base(command, args, signal);
    } finally { active--; }
  };
  const result = await inspectVideo(file, "frames", { timestamps: ["3", "5", "8", "10"], runner });
  expect(peak).toBe(2);
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.images?.map((image) => image.label)).toEqual([
    "Video frame 1 (00:03.0)", "Video frame 2 (00:05.0)",
    "Video frame 3 (00:08.0)", "Video frame 4 (00:10.0)",
  ]);
});

test("missing ffmpeg and invalid timestamps return actionable tool errors", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-video-file-"));
  roots.push(root);
  const file = join(root, "clip.mp4");
  await writeFile(file, Buffer.alloc(128));

  const unavailable = await inspectVideo(file, "meta", { runner: fakeRunner({ ffmpeg: false }) });
  expect(unavailable.ok).toBe(false);
  if (!unavailable.ok) expect(unavailable.output).toContain("VIBEHARNESS_FFMPEG");

  const invalidRange = await inspectVideo(file, "storyboard", {
    start: "abc",
    runner: fakeRunner(),
  });
  expect(invalidRange.ok).toBe(false);
  if (!invalidRange.ok) expect(invalidRange.output).toContain("Invalid start timestamp");

  const runnerForInvalidCalls = fakeRunner();
  const tooManyFrames = await inspectVideo(file, "frames", {
    timestamps: ["1", "2", "3", "4", "5"],
    runner: runnerForInvalidCalls,
  });
  expect(tooManyFrames.ok).toBe(false);
  if (!tooManyFrames.ok) expect(tooManyFrames.output).toContain("At most 4 frames");
  expect(runnerForInvalidCalls.calls).toHaveLength(0);
});

test("read_video uses the protected workspace boundary and follows Spec/Enhance ToolProgram", async () => {
  const { runtime, workspaceRoot, protectedRoot, runner } = await startVideoRuntime();
  await writeFile(join(workspaceRoot, "clip.mp4"), Buffer.alloc(2048));
  await writeFile(join(protectedRoot, "private.mp4"), Buffer.alloc(128));
  const catalog = runtime.get(ToolCatalogToken);

  try {
    const blocked = await catalog.execute("read_video", {
      path: "agent-source/private.mp4",
      mode: "meta",
    }, { sessionId: "video-session", runId: "video-protected" });
    expect(blocked.isError).toBe(true);
    expect(blocked.content).toContain("protected");

    const specResult = await catalog.execute("spec", { tool: "read_video" }, {
      sessionId: "video-session",
      runId: "video-spec",
    }, "meta");
    expect(JSON.parse(specResult.content)).toMatchObject({
      programmable: true,
      state: { maxFrames: 4 },
    });

    const enhanced = await catalog.execute("enhance", {
      tool: "read_video",
      change: { operation: "set_frame_limit", value: 1 },
    }, { sessionId: "video-session", runId: "video-enhance" }, "meta");
    expect(enhanced.isError).not.toBe(true);

    const result = await catalog.execute("read_video", {
      path: "clip.mp4",
      mode: "frames",
      timestamps: ["1", "2"],
    }, { sessionId: "video-session", runId: "video-read", model: "video-test-model" });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("At most 1 frames");

    const state = await catalog.execute("spec", { tool: "read_video" }, {
      sessionId: "video-session",
      runId: "video-spec-after-enhance",
    }, "meta");
    expect(JSON.parse(state.content)).toMatchObject({ state: { maxFrames: 1 } });
    expect(runner.calls.some((call) => call.args.includes("-vf"))).toBe(false);
  } finally {
    await runtime.dispose();
  }
});

test("read_video refuses frame extraction when the selected model has no vision input", async () => {
  const { runtime, workspaceRoot, runner } = await startVideoRuntime({ vision: false });
  await writeFile(join(workspaceRoot, "clip.mp4"), Buffer.alloc(2048));
  const catalog = runtime.get(ToolCatalogToken);

  try {
    const result = await catalog.execute("read_video", {
      path: "clip.mp4",
      mode: "frames",
      timestamps: ["1"],
    }, { sessionId: "video-text-model", runId: "video-no-vision", model: "video-test-model" });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("cannot receive video frames");
    expect(runner.calls).toHaveLength(0);
  } finally {
    await runtime.dispose();
  }
});

test("read_video rejects symlinked video inputs that could escape the workspace", async () => {
  const { runtime, workspaceRoot, runner } = await startVideoRuntime();
  const outsideVideo = join(roots[0]!, "outside.mp4");
  await writeFile(outsideVideo, Buffer.alloc(128));
  const link = join(workspaceRoot, "outside-link.mp4");
  try {
    await symlink(outsideVideo, link, "file");
  } catch {
    await runtime.dispose();
    return;
  }
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read_video", {
      path: "outside-link.mp4",
      mode: "meta",
    }, { sessionId: "video-symlink", runId: "video-symlink" });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("regular file");
    expect(runner.calls).toHaveLength(0);
  } finally {
    await runtime.dispose();
  }
});

test("read_video inspects videos outside the workspace only when Full Access policy allows it", async () => {
  const base = await mkdtemp(join(tmpdir(), "vibeharness-video-full-access-"));
  roots.push(base);
  const workspaceRoot = join(base, "workspace");
  const protectedRoot = join(base, "protected");
  const externalVideos = join(base, "Videos");
  await Promise.all([mkdir(workspaceRoot), mkdir(protectedRoot), mkdir(externalVideos)]);
  const externalClip = join(externalVideos, "wallpaper.mp4");
  await writeFile(externalClip, Buffer.alloc(2048));

  const runner = fakeRunner();
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "video-full-test.runner",
          version: "1",
          provides: [VideoProcessRunnerToken],
        }, (context) => {
          context.provide(VideoProcessRunnerToken, runner);
        }),
      },
      {
        plugin: definePlugin({
          name: "video-full-test.access",
          version: "1",
          provides: [SessionAccessPolicyToken],
        }, (context) => {
          context.provide(SessionAccessPolicyToken, {
            isFullAccess: (sessionId) => sessionId === "full-session" || sessionId === "full-subagent",
          });
        }),
      },
      { plugin: createToolCatalog({ name: "video-full-test.catalog", version: "1" }) },
      { plugin: videoTool, config: { workspaceRoot, protectedRoot } },
    ],
  });
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const blocked = await catalog.execute("read_video", {
      path: externalClip,
      mode: "meta",
    }, { sessionId: "ask-session", runId: "r-ask" });
    expect(blocked.isError).toBe(true);

    const allowed = await catalog.execute("read_video", {
      path: externalClip,
      mode: "meta",
    }, { sessionId: "full-subagent", runId: "r-full" });
    expect(allowed.isError).not.toBe(true);
    expect(allowed.content).toContain("1920x1080");
  } finally {
    await runtime.dispose();
  }
});
