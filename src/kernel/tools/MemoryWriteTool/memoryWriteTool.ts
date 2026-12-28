import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { z } from "zod";
import { resolveMemoryDirectory, saveMemory } from "../../context/Memory/memory.js";
import { MemorySettingsServiceToken, memoryIsEnabled } from "../../context/Memory/memorySettings.js";

const configSchema = z.object({ workspaceRoot: z.string().min(1) });

export const memoryWrite = definePlugin({
  name: "@vibeharness/agent.memory-write",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
  optionalInject: [MemorySettingsServiceToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const memoryEnabled = () => memoryIsEnabled(context.has(MemorySettingsServiceToken)
    ? context.get(MemorySettingsServiceToken)
    : undefined);
  const contentProgram = createNumericToolProgram({
    toolId: "memory_write",
    operation: "set_max_content_characters",
    setting: "maxContentCharacters",
    initialValue: 4_000,
    minimum: 1,
    maximum: 4_000,
    constraints: [
      "Saved memory content is limited to 1 through 4000 characters.",
      "Memory scope isolation, naming rules, secret policy, and storage paths cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "memory_write",
      description: [
        "Save one reusable long-term fact. Use a concise kebab-case name and self-contained content.",
        "User scope applies across workspaces; project scope applies only to this workspace.",
        "Never store secrets, repository facts, or details that only matter to the current task.",
      ].join(" "),
      inputSchema: z.object({
        scope: z.enum(["user", "project"]),
        name: z.string().min(1),
        description: z.string().max(200),
        content: z.string().min(1).max(4_000),
        type: z.enum(["user", "feedback", "project", "reference"]).optional(),
      }),
      permissions: ["memory:write"],
    },
    execute: async ({ scope, name, description, content, type }) => {
      if (!memoryEnabled()) throw new Error("Long-term memory is disabled in Settings.");
      if (content.length > contentProgram.value()) {
        throw new Error(
          `Memory content exceeds the configured ${contentProgram.value()}-character limit.`,
        );
      }
      const directory = await resolveMemoryDirectory(
        scope,
        context.config.workspaceRoot,
        undefined,
        true,
      );
      if (!directory) throw new Error("Memory storage is unavailable.");
      const result = await saveMemory(
        directory,
        name,
        { description, content, ...(type ? { type } : {}) },
      );
      return {
        content: `${result.existed ? "Updated" : "Saved"} ${scope} memory '${name}'.`,
      };
    },
    program: contentProgram.program,
    commitCandidate: contentProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive && memoryEnabled(),
  });
  return () => registration.dispose();
});
