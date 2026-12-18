import {
  definePlugin,
  defineTool,
  SessionStoreToken,
  ToolCatalogToken,
  type SessionStore,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { z } from "zod";

const planSchema = z.object({
  steps: z.array(z.object({
    title: z.string().trim().min(1).max(200),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"]),
  }).strict()).min(1),
  explanation: z.string().trim().max(500).optional(),
}).strict().superRefine((plan, context) => {
  const activeSteps = plan.steps.filter((step) => step.status === "in_progress");
  if (activeSteps.length > 1) {
    context.addIssue({
      code: "custom",
      path: ["steps"],
      message: "Only one step may be in_progress at a time.",
    });
  }
});

export const updatePlanTool = definePlugin({
  name: "@vibeharness/agent.update-plan-tool",
  version: "0.1.0",
  inject: [SessionStoreToken, ToolCatalogToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const sessions: SessionStore = context.get(SessionStoreToken);
  const tool = defineTool({
    definition: {
      name: "update_plan",
      description: [
        "Publish or update the current task checklist with concise steps in execution order.",
        "Use this for multi-step work, not quick fixes. Mark the active step in_progress,",
        "completed steps completed, and leave genuinely unfinished work pending.",
        "The checklist is progress state, not a user-facing final response.",
      ].join(" "),
      inputSchema: planSchema,
      surface: "meta",
      readOnly: false,
      maxOutputBytes: 8_000,
    },
    execute: async ({ steps, explanation }, execution) => {
      await sessions.setPlan(execution.sessionId, {
        steps,
        ...(explanation ? { explanation } : {}),
      });
      const lines = steps.map((step) => {
        const marker = step.status === "completed" ? "x"
          : step.status === "cancelled" ? "-"
          : step.status === "in_progress" ? ">"
          : " ";
        return `- [${marker}] ${step.title} (${step.status})`;
      });
      return {
        content: [
          `Plan updated for session ${execution.sessionId}.`,
          ...(explanation ? [explanation] : []),
          ...lines,
        ].join("\n"),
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
