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
        "Read-only view of task tools, their supported improvements, structured state, recent calls, and errors.",
        "It does not expose or modify Agent internals.",
      ].join(" "),
      inputSchema: z.object({ tool: z.string().optional() }),
      surface: "meta",
      readOnly: true,
      parallelSafe: true,
    },
    execute: async ({ tool }) => {
      const taskTools = catalog.list("task");
      const programs = evolution.list();
      if (tool) {
        const target = taskTools.find((item) => item.definition.name === tool);
        if (!target) {
          return {
            content: `'${tool}' is not an available task tool.`,
            isError: true,
          };
        }
        const program = programs.find((item) => item.toolId === target.id)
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
              programmable: program.capabilities.length > 0,
              state: evolution.inspect(target.id),
              observations,
            },
            null,
            2,
          ),
        };
      }
      const observations = catalog
        .observations(40)
        .filter((entry) => taskTools.some((item) => item.definition.name === entry.toolId))
        .slice(-20);
      const tools = taskTools.map((item) => {
        const program = programs.find((entry) => entry.toolId === item.id)
          ?? item.program.describe();
        return {
          id: item.id,
          name: item.definition.name,
          description: item.definition.description,
          program,
          programmable: program.capabilities.length > 0,
          state: item.program.inspect(),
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
