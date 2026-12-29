import {
  createNumericToolProgram,
  definePlugin,
  ToolCatalogToken,
  ModelProviderToken,
  defineTool,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { extname, relative, resolve } from "node:path";
import { realpath } from "node:fs/promises";
import { z } from "zod";
import { isMediaFile, readWorkspaceFile } from "../ReadTool/readTool.js";
import { ModelVisionCache } from "../modelVision.js";
import { mayReadVisuals, READ_MODALITIES } from "../ReadTool/readModality.js";
import { userSkillReadRoots } from "../../context/Skills/skills.js";
import { toolOutputReadRoots } from "../../context/ToolOutput/toolOutput.js";
import { ExtensionSkillRootsToken } from "../../extensions/Runtime/extensionHost.js";
import {
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_READ_MANY_PATHS = 12;
const MAX_READ_LINES = 800;
const TOTAL_READ_BUDGET_TOKENS = 3_500;

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
  homeDirectory: z.string().min(1).optional(),
  builtinSkillsDirectory: z.string().min(1).optional(),
});

const inputSchema = z.object({
  paths: z.array(z.string().trim().min(1)).min(1).max(MAX_READ_MANY_PATHS),
  folder: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(MAX_READ_LINES).optional()
    .describe("Maximum text lines or spreadsheet rows per file. For PDFs this limits the initial pages; use read with pages for a specific page selection."),
  modality: z.enum(READ_MODALITIES).optional().describe("Auto selects visuals when supported. image and both require a vision model. The batch shares an eight-image limit."),
});

function dedupeKey(root: string, path: string, folder?: string): string {
  const normalized = relative(root, resolve(root, path)).replace(/\\/g, "/");
  const prefixed = folder ? `${folder}:${normalized}` : normalized;
  return process.platform === "win32" ? prefixed.toLowerCase() : prefixed;
}

function displayPath(path: string): string {
  return path.replace(/[\r\n]/g, " ");
}

function readError(path: string, error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error
    && error.code === "ENOENT") {
    return `File not found: ${path}.`;
  }
  return error instanceof Error ? error.message : String(error);
}

export const readMany = definePlugin({
  name: "@vibeharness/agent.read-many",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken, ExtensionSkillRootsToken, ModelProviderToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const extensionSkillRoots = context.has(ExtensionSkillRootsToken)
    ? context.get(ExtensionSkillRootsToken)
    : undefined;
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const provider = context.has(ModelProviderToken) ? context.get(ModelProviderToken) : undefined;
  const visionCache = new ModelVisionCache();
  const lineLimitProgram = createNumericToolProgram({
    toolId: "read_many",
    operation: "set_line_limit",
    setting: "maxLinesPerFile",
    initialValue: 400,
    minimum: 1,
    maximum: MAX_READ_LINES,
    constraints: [
      "The per-file line limit must be between 1 and 800.",
      "The shared 3500-token budget and workspace protections cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "read_many",
      description: "Read several workspace files in one call. The token budget is shared fairly. "
        + "Auto selects visuals for supported files when the model supports vision. Choose text for speed or image/both for explicit visual previews. "
        + "The batch shares an eight-image limit. Use read for focused continuation.",
      inputSchema,
      permissions: ["workspace:read"],
      readOnly: true,
      parallelSafe: true,
      taskWorkspace: true,
    },
    execute: async ({ paths, folder, limit, modality }, execution) => {
      const workspaceFolders = resolvePluginWorkspaceFolders(context, root);
      const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
      const [skillRoots, outputRoots] = await Promise.all([
        userSkillReadRoots(
          context.config.homeDirectory,
          context.config.builtinSkillsDirectory,
          extensionSkillRoots?.(),
        ),
        toolOutputReadRoots(),
      ]);
      const additionalReadRoots = [...skillRoots, ...outputRoots];
      const unique: string[] = [];
      const seen = new Set<string>();
      for (const path of paths) {
        const key = dedupeKey(root, path, folder);
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(path);
      }

      const budgetPerFile = Math.max(
        128,
        Math.floor(TOTAL_READ_BUDGET_TOKENS / unique.length),
      );
      const explicitVisual = modality === "image" || modality === "both";
      const wantsVisual = unique.some((path) => mayReadVisuals(path, modality));
      const vision = wantsVisual && await visionCache.supports(provider, execution.model);
      if (explicitVisual && !vision) return { content: 'Image output requires a vision-capable model. Use modality="text".', isError: true };
      const images: import("@vibeharness/sdk").ImageAttachment[] = [];
      const readOne = async (path: string) => {
        let content: string;
        try {
          const visualLimitReached = Boolean(vision && mayReadVisuals(path, modality) && images.length >= 8);
          const result = await readWorkspaceFile(root, protectedRoot, path, {
            ...(isMediaFile(path) || extname(path).toLowerCase() === ".pdf"
              ? (limit === undefined ? {} : { limit })
              : { limit: Math.min(limit ?? lineLimitProgram.value(), lineLimitProgram.value()) }),
            budgetTokens: budgetPerFile,
            workspaceFolders,
            ...(folder ? { folder } : {}),
            additionalReadRoots,
            modality: visualLimitReached ? "text" : modality ?? "auto",
            vision: Boolean(vision),
            ...(!visualLimitReached && vision ? { maxImages: 8 - images.length } : {}),
            ...(execution.signal ? { signal: execution.signal } : {}),
            ...(allowOutsideWorkspace ? { allowOutsideWorkspace: true } : {}),
          });
          content = result.content;
          if (visualLimitReached) content += "\nVisual batch limit reached. Read this file separately for images.";
          for (const image of result.images ?? []) {
            if (images.length >= 8) { content += "\nAdditional images omitted by the batch limit."; break; }
            images.push({ ...image, label: `${displayPath(path)} · ${image.label ?? "Image"}` });
          }
        } catch (error) {
          content = readError(path, error);
        }
        return `=== ${displayPath(path)} ===\n${content}`;
      };
      // Rendering is expensive. Keep visual work bounded and preserve file ordering.
      const sections = new Array<string>(unique.length);
      if (vision) {
        for (const [index, path] of unique.entries()) sections[index] = await readOne(path);
      } else {
        // Bound simultaneous file and document parsers even for text-only batches.
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(4, unique.length) }, async () => {
          while (next < unique.length) {
            const index = next++;
            sections[index] = await readOne(unique[index]!);
          }
        }));
      }

      return {
        content: `Read ${unique.length} files:\n\n${sections.join("\n\n")}`,
        ...(images.length ? { images } : {}),
      };
    },
    program: lineLimitProgram.program,
    commitCandidate: lineLimitProgram.commitCandidate,
  });

  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
