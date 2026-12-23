import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { z } from "zod";
import { WorkflowSessionToken } from "../../architecture/module.js";

const laneSchema = z.object({
  id: z.string().trim().min(1).max(41),
  objective: z.string().trim().min(1).max(2_000),
  ownedPaths: z.array(z.string().trim().min(1).max(500)).optional(),
  verificationCommands: z.array(z.string().trim().min(1).max(1_000)).optional(),
  dependsOn: z.array(z.string().trim().min(1).max(41)).optional(),
});

const inputSchema = z.discriminatedUnion("tier", [
  z.object({
    tier: z.literal("T0"),
    taskShape: z.string().trim().min(1).max(2_000),
    lanes: z.unknown().optional(),
  }).strict(),
  z.object({
    tier: z.literal("T1"),
    taskShape: z.string().trim().min(1).max(2_000),
    lanes: z.unknown().optional(),
  }).strict(),
  z.object({
    tier: z.literal("T2"),
    taskShape: z.string().trim().min(1).max(2_000),
    lanes: z.array(laneSchema).min(1),
  }).strict(),
]);

export const admitTool = definePlugin({
  name: "@vibeharness/agent.admit-tool",
  version: "0.1.0",
  inject: [ToolCatalogToken, WorkflowSessionToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const workflows = context.get(WorkflowSessionToken);
  const laneCountProgram = createNumericToolProgram({
    toolId: "admit",
    operation: "set_max_lanes",
    setting: "maxLanes",
    initialValue: 6,
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    constraints: [
      "This setting may lower the graph's T2 lane limit; the graph remains authoritative and can be configured as unlimited.",
      "Task tiers, disjoint-path validation, gate evidence, and workflow-owned policy cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "admit",
      description: [
        "Classify a task before using any mutating or delegation tool.",
        "Choose T0 for trivial work, T1 for one governed lane, or T2 for independent lanes.",
        "Omit lanes for T0 and T1. T1 always uses one implicit lane; if lanes are supplied with T1 they are ignored. T2 requires explicit lane ids and non-overlapping owned paths.",
      ].join(" "),
      inputSchema,
      readOnly: false,
      permissions: ["workflow:admit"],
      maxOutputBytes: 8_000,
    },
    execute: async (input, execution) => {
      if (input.tier === "T2" && (input.lanes?.length ?? 0) > laneCountProgram.value()) {
        return {
          content: `Admission rejected: at most ${laneCountProgram.value()} lanes are allowed.`,
          isError: true,
        };
      }
      const result = await workflows.admit(execution.sessionId, {
        tier: input.tier,
        taskShape: input.taskShape,
        ...(input.tier === "T2" ? {
          lanes: input.lanes.map((lane) => ({
            id: lane.id,
            objective: lane.objective,
            ...(lane.ownedPaths === undefined ? {} : { ownedPaths: lane.ownedPaths }),
            ...(lane.verificationCommands === undefined
              ? {}
              : { verificationCommands: lane.verificationCommands }),
            ...(lane.dependsOn === undefined ? {} : { dependsOn: lane.dependsOn }),
          })),
        } : input.lanes === undefined ? {} : { lanes: [] }),
      });
      return result.ok
        ? { content: result.report }
        : { content: result.error, isError: true };
    },
    program: laneCountProgram.program,
    commitCandidate: laneCountProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
