import {
  definePlugin,
  defineTool,
  ModelProviderToken,
  ToolCatalogToken,
  createNumericToolProgram,
  createServiceToken,
  type ModelProvider,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { resolveWorkspacePath } from "../../workspace/Files/workspacePath.js";
import {
  defaultVideoProcessRunner,
  inspectVideo,
  MAX_VIDEO_FRAMES,
  type ProcessRunner,
} from "./video.js";

export const VideoProcessRunnerToken = createServiceToken<ProcessRunner>(
  "agent.video.process-runner",
);

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

import {
  resolveFolderPathTarget,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";
const inputSchema = z.object({
  path: z.string().trim().min(1),
  folder: z.string().trim().min(1).optional(),
  mode: z.enum(["meta", "samples", "storyboard", "frames"]).default("meta"),
  start: z.string().optional(),
  end: z.string().optional(),
  timestamps: z.array(z.string().trim().min(1)).max(MAX_VIDEO_FRAMES).optional(),
}).strict();

export const videoTool = definePlugin({
  name: "@vibeharness/agent.video",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
  optionalInject: [ModelProviderToken, VideoProcessRunnerToken, WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const workspaceRoot = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const provider = context.has(ModelProviderToken)
    ? context.get(ModelProviderToken)
    : undefined;
  const runner = context.has(VideoProcessRunnerToken)
    ? context.get(VideoProcessRunnerToken)
    : defaultVideoProcessRunner;
  const visionCache = new Map<string, boolean>();
  const frameLimit = createNumericToolProgram({
    toolId: "read_video",
    operation: "set_frame_limit",
    setting: "maxFrames",
    initialValue: MAX_VIDEO_FRAMES,
    minimum: 1,
    maximum: MAX_VIDEO_FRAMES,
    constraints: [
      "The exact-frame request limit can be lowered from 4 to 1.",
      "The 3x3 storyboard, workspace path guard, 4 GB input ceiling, and ffmpeg timeout cannot be changed.",
    ],
  });

  const tool = defineTool({
    definition: {
      name: "read_video",
      description: [
        "Inspect a workspace video with ffmpeg. mode=meta reports duration, resolution, frame rate, and audio without images.",
        "mode=samples returns up to 4 labeled images in one pass; mode=storyboard returns 9 frames as one 3x3 image; mode=frames extracts up to 4 exact timestamps.",
        "Frame modes require a vision-capable selected model and a system ffmpeg installation.",
      ].join(" "),
      inputSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async ({ path, folder, mode, start, end, timestamps }, execution) => {
      try {
        const workspaceFolders = resolvePluginWorkspaceFolders(context, workspaceRoot);
        const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
        const target = await resolveFolderPathTarget(
          workspaceFolders,
          protectedRoot,
          path,
          {
            ...(folder ? { folder } : {}),
            ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
          },
        );
        if (!target.info?.isFile()) {
          return { content: "The selected path is not a regular file.", isError: true };
        }
        const canonicalTarget = target.path;
        if (mode !== "meta" && !(await selectedModelSupportsVision(provider, execution.model, visionCache))) {
          return {
            content: 'This model cannot receive video frames. Use mode="meta" or select a model with image input enabled.',
            isError: true,
          };
        }
        const result = await inspectVideo(canonicalTarget, mode, {
          ...(start === undefined ? {} : { start }),
          ...(end === undefined ? {} : { end }),
          ...(timestamps === undefined ? {} : { timestamps }),
          maxFrames: frameLimit.value(),
          ...(execution.signal === undefined ? {} : { signal: execution.signal }),
          runner,
        });
        return {
          content: result.output,
          ...(result.ok && result.images ? { images: result.images } : {}),
          ...(!result.ok ? { isError: true } : {}),
        };
      } catch (error) {
        return {
          content: error instanceof Error ? error.message : String(error),
          isError: true,
        };
      }
    },
    program: frameLimit.program,
    commitCandidate: frameLimit.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function selectedModelSupportsVision(
  provider: ModelProvider | undefined,
  modelId: string | undefined,
  cache: Map<string, boolean>,
): Promise<boolean> {
  if (!provider) return false;
  const defaultProvider = process.env.VIBEHARNESS_DEFAULT_PROVIDER === "openai"
    ? "openai"
    : "deepseek";
  const key = modelId ?? `default:${defaultProvider}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  try {
    const model = modelId
      ? await provider.resolveModel(modelId)
      : (await provider.listModels()).find((item) => item.provider === defaultProvider);
    const supportsVision = model?.vision === true;
    cache.set(key, supportsVision);
    return supportsVision;
  } catch {
    return false;
  }
}
