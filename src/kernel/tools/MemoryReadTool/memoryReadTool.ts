import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { z } from "zod";
import { readMemory, resolveMemoryDirectory } from "../../context/Memory/memory.js";
import { MemorySettingsServiceToken, memoryIsEnabled } from "../../context/Memory/memorySettings.js";

const configSchema = z.object({ workspaceRoot: z.string().min(1) });

export const memoryRead = definePlugin({
  name: "@vibeharness/agent.memory-read",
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
    toolId: "memory_read",
    operation: "set_max_content_characters",
    setting: "maxContentCharacters",
    initialValue: 4_000,
    minimum: 1,
    maximum: 4_000,
    constraints: [
      "A returned memory is limited to 1 through 4000 characters.",
      "Memory scope isolation, path validation, and stored files cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "memory_read",
      description: "Read one saved long-term memory fact by scope and name.",
      inputSchema: z.object({
        scope: z.enum(["user", "project"]),
        name: z.string().min(1),
      }),
      permissions: ["memory:read"],
      readOnly: true,
      parallelSafe: true,
    },
    execute: async ({ scope, name }) => {
      if (!memoryEnabled()) return { content: "Long-term memory is disabled in Settings.", isError: true };
      const directory = await resolveMemoryDirectory(scope, context.config.workspaceRoot);
      if (!directory) return { content: `Memory '${name}' was not found.`, isError: true };
      const record = await readMemory(directory, name);
      if (!record) return { content: `Memory '${name}' was not found.`, isError: true };
      const maxCharacters = contentProgram.value();
      if (record.raw.length <= maxCharacters) return { content: record.raw };
      return {
        content: record.raw.slice(0, maxCharacters)
          + `\n[Memory excerpt truncated at ${maxCharacters} characters.]`,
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
