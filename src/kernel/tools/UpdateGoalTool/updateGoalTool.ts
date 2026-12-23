import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { z } from "zod";
import {
  readPersistentSessionGoal,
  SessionDirectoryToken,
  writePersistentSessionGoal,
} from "../../context/Sessions/sessions.js";

const updateGoalSchema = z.object({
  status: z.enum(["active", "blocked", "complete"]),
  progress: z.string().trim().max(8_000).optional(),
  evidence: z.array(z.string().trim().min(1).max(2_000)).max(100).optional(),
  stopReason: z.string().trim().max(2_000).optional(),
}).strict().superRefine((input, context) => {
  if (input.status === "complete" && (!input.evidence || input.evidence.length === 0)) {
    context.addIssue({
      code: "custom",
      path: ["evidence"],
      message: "Concrete verification evidence is required before completing a goal.",
    });
  }
  if (input.status === "blocked" && !input.stopReason?.trim()) {
    context.addIssue({
      code: "custom",
      path: ["stopReason"],
      message: "Explain what is blocking further progress.",
    });
  }
});

export const updateGoalTool = definePlugin({
  name: "@vibeharness/agent.update-goal-tool",
  version: "0.1.0",
  inject: [ToolCatalogToken, SessionDirectoryToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const directory = context.get(SessionDirectoryToken);
  const tool = defineTool({
    definition: {
      name: "update_goal",
      description: [
        "Update the durable goal for this session after checking concrete evidence.",
        "Use active while meaningful work remains, blocked only when a real dependency prevents progress,",
        "and complete only when the objective is satisfied and concrete verification evidence is provided.",
        "Do not use this tool to replace or weaken the user's objective.",
      ].join(" "),
      inputSchema: updateGoalSchema,
      surface: "meta",
      readOnly: false,
      maxOutputBytes: 8_000,
    },
    execute: async ({ status, progress, evidence, stopReason }, execution) => {
      const current = await readPersistentSessionGoal(directory, execution.sessionId);
      if (!current) return { content: "No durable goal is set for this session.", isError: true };
      const base = status === "active"
        ? (({ stopReason: _stopReason, ...rest }) => rest)(current)
        : current;
      const next = {
        ...base,
        status,
        updatedAt: new Date().toISOString(),
        ...(progress === undefined ? {} : { progress }),
        ...(evidence === undefined ? {} : { evidence }),
        ...(stopReason === undefined ? {} : { stopReason }),
      };
      await writePersistentSessionGoal(directory, execution.sessionId, next);
      return {
        content: [
          `Goal status updated: ${status}.`,
          `Objective: ${current.objective}`,
          ...(progress ? [`Progress: ${progress}`] : []),
          ...(evidence?.length ? [`Evidence:\n${evidence.map((item) => `- ${item}`).join("\n")}`] : []),
          ...(stopReason ? [`Stop reason: ${stopReason}`] : []),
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
