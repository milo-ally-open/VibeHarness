import { definePlugin, EvolutionManagerToken, ToolCatalogToken, defineTool, type Tool, type ToolCatalog } from "@vibeharness/sdk";
import { z } from "zod";

export const spec = definePlugin({
  name: "@vibeharness/agent.spec",
  version: "0.1.0",
  inject: [ToolCatalogToken, EvolutionManagerToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const evolution = context.get(EvolutionManagerToken);
  const tool: Tool<unknown> = defineTool({
    definition: {
      name: "spec",
      description: [
        "Read-only view of registered task and meta tools, their supported improvements, structured state, recent calls, and errors.",
        "It does not expose or modify Agent internals.",
      ].join(" "),
      inputSchema: z.object({ tool: z.string().optional() }),
      surface: "meta",
      readOnly: true,
      parallelSafe: true,
    },
    execute: async ({ tool }) => {
      const taskTools = catalog.list("task");
      const metaTools = catalog.list("meta");
      const registeredTools = [...taskTools, ...metaTools];
      const programs = evolution.list();
      if (tool) {
        const target = registeredTools.find((item) => item.definition.name === tool);
        if (!target) {
          return {
            content: JSON.stringify({
              available: false,
              requestedTool: tool,
              message: `'${tool}' is not registered in this Agent runtime's task or meta tool catalog. Provider-managed wrappers are not Agent tools and cannot be inspected here.`,
            }, null, 2),
          };
        }
        const evolutionProgram = programs.find((item) => item.toolId === target.id);
        const program = evolutionProgram
          ?? target.program.describe();
        const observations = catalog
          .observations(40)
          .filter((entry) => entry.toolId === target.definition.name)
          .slice(-20);
        return {
          content: JSON.stringify(
            {
              tool: {
                id: target.id,
                name: target.definition.name,
                description: target.definition.description,
                inputSchema: target.definition.inputJsonSchema
                  ?? z.toJSONSchema(target.definition.inputSchema),
              },
              program,
              surface: target.definition.surface,
              programmable: evolutionProgram !== undefined && program.capabilities.length > 0,
              state: evolutionProgram === undefined
                ? target.program.inspect()
                : evolution.inspect(target.id),
              observations,
            },
            null,
            2,
          ),
        };
      }
      const observations = catalog
        .observations(40)
        .filter((entry) => registeredTools.some((item) => item.definition.name === entry.toolId))
        .slice(-20);
      const tools = registeredTools.map((item) => {
        const evolutionProgram = programs.find((entry) => entry.toolId === item.id);
        const program = evolutionProgram
          ?? item.program.describe();
        return {
          id: item.id,
          name: item.definition.name,
          description: item.definition.description,
          surface: item.definition.surface,
          program,
          programmable: evolutionProgram !== undefined && program.capabilities.length > 0,
          state: evolutionProgram === undefined
            ? item.program.inspect()
            : evolution.inspect(item.id),
        };
      });
      return {
        content: JSON.stringify({ tools, recentCalls: observations }, null, 2),
      };
    },
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
