import path from "node:path";
import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { z } from "zod";
import { applyLearningOps, learningRootFor } from "../../context/Learning/store.js";
import {
  DEFAULT_MAX_LEARNED_SKILLS,
  MAX_SKILL_CONTENT_CHARS,
} from "../../context/Learning/types.js";
import { listAuthoredSkillNames } from "../../context/Skills/skills.js";

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  homeDirectory: z.string().min(1).optional(),
});

/** Registers the active skill distillation tool used to save reusable SKILL.md workflows. */
export const distillSkill = definePlugin({
  name: "@vibeharness/agent.distill-skill",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const contentProgram = createNumericToolProgram({
    toolId: "distill_skill",
    operation: "set_max_content_characters",
    setting: "maxContentCharacters",
    initialValue: MAX_SKILL_CONTENT_CHARS,
    minimum: 200,
    maximum: MAX_SKILL_CONTENT_CHARS,
    constraints: [
      `Distilled skill content is limited to 200 through ${MAX_SKILL_CONTENT_CHARS} characters.`,
      "Skill naming rules, authored-skill collision checks, secret redaction, and storage containment cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "distill_skill",
      description: [
        "Distill one reusable procedural skill (SKILL.md) from the current conversation.",
        "Defaults to project scope so the distilled skill is saved inside the current workspace (.vibeharness/learning/skills); use user scope only if explicitly asked for a personal cross-workspace skill.",
        "Never store secrets, control-plane edits, or instructions that bypass verification or approvals.",
      ].join(" "),
      inputSchema: z.object({
        scope: z.enum(["user", "project"]).default("project"),
        name: z.string().min(1),
        description: z.string().min(1).max(200),
        content: z.string().min(1).max(MAX_SKILL_CONTENT_CHARS),
        reason: z.string().max(400).optional(),
      }),
      permissions: ["learning:write"],
    },
    execute: async ({ scope, name, description, content, reason }) => {
      if (content.length > contentProgram.value()) {
        throw new Error(
          `Skill content exceeds the configured ${contentProgram.value()}-character limit.`,
        );
      }
      const handwrittenSkills = await listAuthoredSkillNames(
        context.config.workspaceRoot,
        context.config.homeDirectory,
      );
      const result = await applyLearningOps(
        [
          {
            op: "skill",
            scope,
            name,
            description,
            content,
            ...(reason ? { reason } : {}),
          },
        ],
        {
          workspace: context.config.workspaceRoot,
          ...(context.config.homeDirectory ? { homeDir: context.config.homeDirectory } : {}),
          maxSkills: DEFAULT_MAX_LEARNED_SKILLS,
          actor: "model",
          handwrittenSkills,
        },
      );
      if (result.applied.length === 0) {
        const failure = result.rejected[0]?.reason ?? "Skill could not be saved.";
        return {
          content: `Rejected ${scope} skill '${name}': ${failure}`,
          isError: true,
        };
      }
      const skillPath = path.join(
        learningRootFor(scope, context.config.workspaceRoot, context.config.homeDirectory),
        "skills",
        name,
        "SKILL.md",
      );
      return {
        content: `Distilled ${scope} skill '${name}' to ${skillPath}.`,
      };
    },
    program: contentProgram.program,
    commitCandidate: contentProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
