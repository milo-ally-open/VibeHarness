import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { z } from "zod";
import { deleteMemory, resolveMemoryDirectory } from "../../context/Memory/memory.js";

const configSchema = z.object({ workspaceRoot: z.string().min(1) });

export const memoryDelete = definePlugin({
  name: "@vibeharness/agent.memory-delete",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const nameProgram = createNumericToolProgram({
    toolId: "memory_delete",
    operation: "set_max_name_length",
    setting: "maxNameLength",
    initialValue: 64,
    minimum: 1,
    maximum: 64,
    constraints: [
      "Memory names are limited to 1 through 64 characters.",
      "The tool only deletes one validated fact in the requested scope; scope and storage guards cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "memory_delete",
      description: "Delete one outdated long-term memory fact by scope and name.",
      inputSchema: z.object({
        scope: z.enum(["user", "project"]),
        name: z.string().min(1),
      }),
      permissions: ["memory:delete"],
    },
    execute: async ({ scope, name }) => {
      if (name.length > nameProgram.value()) {
        return {
          content: `Memory name exceeds the configured ${nameProgram.value()}-character limit.`,
          isError: true,
        };
      }
      const directory = await resolveMemoryDirectory(scope, context.config.workspaceRoot);
      const removed = directory ? await deleteMemory(directory, name) : false;
      return {
        content: removed
          ? `Deleted ${scope} memory '${name}'.`
          : `Memory '${name}' was not found.`,
        ...(!removed ? { isError: true } : {}),
      };
    },
    program: nameProgram.program,
    commitCandidate: nameProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
