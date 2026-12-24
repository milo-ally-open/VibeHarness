import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SubagentRunnerToken,
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
  definePlugin,
  type SubagentRunner,
} from "@vibeharness/sdk";
import { admitTool } from "../AdmitTool/admitTool.js";
import { taskTool } from "./taskTool.js";
import {
  WorkflowSessionToken,
  workflowSessions,
} from "../../architecture/Workflow/workflowSessions.js";
import {
  createWorkflowSeed,
  saveWorkflowDocument,
} from "../../architecture/Workflow/workflowDocument.js";
import type { ChildResult } from "../../subagents/Results/childResult.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";

const temporaryDirectories: string[] = [];
const environmentKeys = ["VIBEHARNESS_CONFIG_DIR", "VIBEHARNESS_WORKSPACE_ROOT"] as const;
const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("task tool applies a gate from the child's host-verified result", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-task-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  const workflowDocument = createWorkflowSeed();
  await saveWorkflowDocument({
    ...workflowDocument,
    nodes: workflowDocument.nodes.map((node) => node.id === "implementer"
      ? {
          ...node,
          data: { ...node.data, maxIterations: 42, maxTokens: 11_000, maxToolCalls: 7 },
        }
      : node),
  }, workspace);

  const childBudgets: Array<{
    maxIterations?: number;
    budget?: { maxTokens?: number | null; maxToolCalls?: number | null; deadlineMs?: number | null };
  }> = [];
  const parentCallIds: Array<string | undefined> = [];
  const childModels: Array<string | undefined> = [];
  const waitedFor: string[] = [];
  const waitedTimeouts: Array<number | undefined> = [];
  const childTasks: string[] = [];
  let childResult: ChildResult = {
    status: "completed",
    summary: "Implemented the assigned change.",
    findings: [],
    checked: [],
    filesChanged: ["src/feature.ts"],
    commands: [],
    blockMissing: false,
    valid: true,
  };
  let childSessionId = "child-implementer-1";
  const subagent = definePlugin({
    name: "task-tool-gate-test.subagent",
    version: "1",
    provides: [SubagentRunnerToken],
  }, (context) => {
    const runner: SubagentRunner = {
      async run(request) {
        childBudgets.push({
          ...(request.maxIterations === undefined ? {} : { maxIterations: request.maxIterations }),
          ...(request.budget === undefined ? {} : { budget: request.budget }),
        });
        childTasks.push(request.task);
        parentCallIds.push(request.parentCallId);
        childModels.push(request.model);
        return {
          summary: "Child implementation report.",
          sessionId: childSessionId,
          toolCalls: 2,
          childResult,
        } as Awaited<ReturnType<SubagentRunner["run"]>> & { readonly childResult: ChildResult };
      },
      async waitFor(sessionId, options) {
        waitedFor.push(`${sessionId}:${options.parentSessionId}`);
        waitedTimeouts.push(options.timeoutMs);
        return {
          summary: "Background task completed.",
          sessionId,
          status: "completed",
        };
      },
    };
    context.provide(SubagentRunnerToken, runner);
  });

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "task-tool-gate-test.catalog", version: "1" }) },
      { plugin: workflowSessions, config: { workspaceRoot: workspace } },
      { plugin: subagent },
      { plugin: admitTool },
      { plugin: taskTool },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const context = {
      runId: "parent-run",
      sessionId: "parent-session",
      toolCallId: "delegate-review-1",
      model: "deepseek/deepseek-chat",
    };
    await catalog.execute("admit", {
      tier: "T1",
      taskShape: "Implement and independently verify a feature.",
    }, context);
    const result = await catalog.execute("task", {
      task: "Implement the feature.",
      role: "implementer",
    }, context);

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("Gate 'G4' passed");
    expect(childBudgets[0]).toMatchObject({
      maxIterations: 42,
      budget: { maxTokens: 11_000, maxToolCalls: 7 },
    });
    expect(childBudgets[0]?.budget?.deadlineMs).toBeNull();
    expect(parentCallIds[0]).toBe("delegate-review-1");
    expect(childModels[0]).toBe("deepseek/deepseek-chat");
    const workflow = await runtime.get(WorkflowSessionToken).get("parent-session");
    expect(workflow.frontier()).toContain("await G5");

    const waited = await catalog.execute("task", {
      mode: "wait",
      agent_id: "subagent-background-1",
      timeout_ms: 120_000,
    }, context);
    expect(waited.isError).toBeUndefined();
    expect(waited.content).toBe("Background task completed.");
    expect(waitedFor).toEqual(["subagent-background-1:parent-session"]);
    expect(waitedTimeouts).toEqual([120_000]);

    const waitedWithDescription = await catalog.execute("task", {
      mode: "wait",
      agent_id: "subagent-background-2",
      task: "Retrieve review results.",
      background: false,
      role: "implementer",
    }, context);
    expect(waitedWithDescription.isError).toBeUndefined();
    expect(waitedWithDescription.content).toBe("Background task completed.");

    const waitedImplicitMode = await catalog.execute("task", {
      agent_id: "subagent-background-3",
    }, context);
    expect(waitedImplicitMode.isError).toBeUndefined();
    expect(waitedImplicitMode.content).toBe("Background task completed.");

    childResult = {
      status: "failed",
      summary: "The independent review found a major issue.",
      findings: [{ severity: "major", message: "The change is not safe." }],
      checked: [],
      filesChanged: [],
      commands: [],
      blockMissing: false,
      valid: true,
    };
    childSessionId = "child-reviewer-1";
    const failedReview = await catalog.execute("task", {
      task: "Review the implementation.",
      role: "reviewer",
    }, context);

    expect(failedReview.isError).toBe(true);
    expect(failedReview.content).toContain("Gate 'G5' failed");
    expect(workflow.frontier()).toContain("await G4");

    const enhanced = await catalog.execute("enhance", {
      tool: "task",
      change: { operation: "set_max_task_characters", value: 5 },
    }, context, "meta");
    const inspected = await catalog.execute("spec", { tool: "task" }, context, "meta");
    const rejected = await catalog.execute("task", {
      task: "Review the change.",
      role: "reviewer",
    }, context);

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxTaskCharacters: 5 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("5-character limit");
    expect(childBudgets).toHaveLength(2);

    const raisedTaskLimit = await catalog.execute("enhance", {
      tool: "task",
      change: { operation: "set_max_task_characters", value: 9_000 },
    }, context, "meta");
    const longTask = "x".repeat(8_500);
    const acceptedLongTask = await catalog.execute("task", {
      task: longTask,
      role: "reviewer",
    }, context);
    expect(raisedTaskLimit.isError).not.toBe(true);
    expect(acceptedLongTask.isError).toBe(true);
    expect(acceptedLongTask.content).not.toContain("character limit");
    expect(childTasks.at(-1)).toContain(longTask);
  } finally {
    await runtime.dispose();
  }
});
