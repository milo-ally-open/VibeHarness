import { definePlugin, EvolutionManagerToken } from "@vibeharness/system";
import { ToolCatalogToken, type Tool, type ToolCatalog } from "@vibeharness/tool";
import { defineTool } from "@vibeharness/sdk";
import { z } from "zod";

export const specPlugin = definePlugin({
  name: "@vibeharness/vibe-coder-agent.spec",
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
    },
    execute: async ({ tool }) => {
      const programs = evolution.list();
      if (tool) {
        const program = programs.find((item) => item.toolId === tool);
        if (!program) return { content: `'${tool}' is not an evolvable task tool.`, isError: true };
        const observations = catalog
          .observations(40)
          .filter((entry) => entry.toolId === tool)
          .slice(-20);
        return {
          content: JSON.stringify(
            { program, state: evolution.inspect(tool), observations },
            null,
            2,
          ),
        };
      }
      const taskTools = catalog.list("task");
      const observations = catalog
        .observations(40)
        .filter((entry) => taskTools.some((item) => item.definition.name === entry.toolId))
        .slice(-20);
      const tools = taskTools.map((item) => ({
        name: item.definition.name,
        description: item.definition.description,
      }));
      return {
        content: JSON.stringify({ programs, tools, recentCalls: observations }, null, 2),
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
