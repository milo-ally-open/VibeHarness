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
  if (input.status === "active" && !input.progress?.trim()) {
    context.addIssue({
      code: "custom",
      path: ["progress"],
      message: "Describe the concrete progress made and the remaining work.",
    });
  }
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
        "Only available in explicit Goal mode with an active durable goal. Never use for ordinary tasks, delegated assignments, or update_plan checklists. Call active after a meaningful milestone with concrete progress and remaining work.",
        "Then continue executing the next step. Before your final response, check the entire objective against actual results.",
        "Use complete only when every acceptance criterion is satisfied and provide concrete verification evidence.",
        "Use blocked only when an external dependency prevents useful work and explain the dependency in stopReason.",
        "Do not use this tool to replace or weaken the user's objective.",
      ].join(" "),
      inputSchema: updateGoalSchema,
      surface: "meta",
      readOnly: false,
      maxOutputBytes: 8_000,
    },
    execute: async ({ status, progress, evidence, stopReason }, execution) => {
      const current = await readPersistentSessionGoal(directory, execution.sessionId);
      if (execution.signal?.aborted) return { content: "Goal update cancelled.", isError: true };
      if (!current) return { content: "No durable goal is set for this session.", isError: true };
      if (current.status === "paused") return { content: "The user paused this goal. Resume it before updating it.", isError: true };
      if (current.status !== "active") return { content: "This goal is no longer active. The user must resume it before it can be updated.", isError: true };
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
