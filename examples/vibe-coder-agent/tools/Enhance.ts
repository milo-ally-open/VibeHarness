import { definePlugin, EvolutionManagerToken } from "@vibeharness/system";
import { ToolCatalogToken, type Tool, type ToolCatalog } from "@vibeharness/tool";
import { defineTool } from "@vibeharness/sdk";
import { z } from "zod";

export const enhancePlugin = definePlugin({
  name: "@vibeharness/vibe-coder-agent.enhance",
  version: "0.1.0",
  inject: [ToolCatalogToken, EvolutionManagerToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const evolution = context.get(EvolutionManagerToken);
  const tool: Tool<unknown> = defineTool({
    definition: {
      name: "enhance",
      description: [
        "Request an improvement for a task tool.",
        "The target tool defines its own structured changes.",
        "The system validates every candidate before activating it.",
      ].join(" "),
      inputSchema: z.object({ tool: z.string().min(1), change: z.unknown() }),
      surface: "meta",
    },
    execute: async ({ tool, change }) => {
      const result = await evolution.evolve(tool, change);
      return { content: JSON.stringify(result) };
    },
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
