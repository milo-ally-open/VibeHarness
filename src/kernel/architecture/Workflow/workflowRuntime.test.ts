import { expect, test } from "bun:test";
import { createWorkflowSeed } from "./workflowDocument.js";
import {
  DEFAULT_WORKFLOW_REPAIR_LIMIT,
  MAIN_WORKFLOW_LANE_ID,
  WorkflowRuntime,
  WORKFLOW_ADMISSION_TOOLS,
  resolveWorkflowLimit,
  type WorkflowEvidence,
} from "./workflowRuntime.js";

function evidence(overrides: Partial<WorkflowEvidence> = {}): WorkflowEvidence {
  return {
    valid: true,
    status: "completed",
    summary: "verified result",
    filesChanged: ["src/agent.ts"],
    commands: [{ argv: "bun test", exitCode: 0 }],
    findings: [],
    ...overrides,
  };
}

test("admits T0/T1 workflows and rejects malformed tiers and lane modes", () => {
  expect(WORKFLOW_ADMISSION_TOOLS.has("patch")).toBe(true);
  expect(WORKFLOW_ADMISSION_TOOLS.has("multi_edit")).toBe(true);
  expect(WORKFLOW_ADMISSION_TOOLS.has("delete_file")).toBe(true);
  expect(WORKFLOW_ADMISSION_TOOLS.has("move_file")).toBe(true);
  const workflow = new WorkflowRuntime(createWorkflowSeed());
  expect(workflow.admit({ tier: "T9", taskShape: "task" }).ok).toBe(false);
  expect(workflow.admit({ tier: "T1", taskShape: "  " }).ok).toBe(false);

  const t1WithModelGeneratedLanes = workflow.admit({
    tier: "T1",
    taskShape: "Change the requested files.",
    lanes: [{ id: "generic", objective: "Implement the request." }],
  });
  expect(t1WithModelGeneratedLanes.ok).toBe(true);
  if (t1WithModelGeneratedLanes.ok) {
    expect(t1WithModelGeneratedLanes.report).not.toContain("supplied lanes were ignored");
  }
  expect(workflow.state?.lanes.map((lane) => lane.id)).toEqual([MAIN_WORKFLOW_LANE_ID]);
  workflow.reset();

  const t0 = workflow.admit({ tier: "T0", taskShape: "Explain a type." });
  expect(t0.ok).toBe(true);
  expect(workflow.active).toBe(false);
  expect(workflow.needsAdmission).toBe(false);

  const t1 = workflow.admit({ tier: "T1", taskShape: "Implement a focused change." });
  expect(t1.ok).toBe(true);
  expect(workflow.state?.lanes[0]?.id).toBe(MAIN_WORKFLOW_LANE_ID);
  expect(workflow.state?.lanes[0]?.status).toBe("active");
  expect(workflow.active).toBe(true);
});

test("workflow graph exposes root and role overrides and appends tier instructions", () => {
  const document = createWorkflowSeed();
  const configured = {
    ...document,
    nodes: document.nodes.map((node) => {
      if (node.id === "main") {
        return {
          ...node,
          data: {
            ...node.data,
            systemPrompt: "Root workflow prompt",
            tools: ["read", "task"],
            maxDepth: 3,
            maxChildrenPerRun: 7,
            maxParallelToolCalls: 4,
            maxIterations: 240,
            maxTokens: 88_000,
            maxToolCalls: 320,
            deadlineMs: 45 * 60_000,
          },
        };
      }
      if (node.id === "reviewer") {
        return {
          ...node,
          data: {
            ...node.data,
            systemPrompt: "Review with this rubric",
            tools: ["read"],
            maxIterations: 42,
            maxTokens: 12_000,
            maxToolCalls: 9,
            deadlineMs: 18 * 60_000,
          },
        };
      }
      if (node.id === "T1") {
        return { ...node, data: { ...node.data, instructions: "Keep the patch focused." } };
      }
      return node;
    }),
  };
  const workflow = new WorkflowRuntime(configured);

  expect(workflow.agentLimits).toEqual({
    maxDepth: 3,
    maxChildrenPerRun: 7,
    maxParallelToolCalls: 4,
    maxIterations: 240,
    maxTokens: 88_000,
    maxToolCalls: 320,
    deadlineMs: 45 * 60_000,
  });
  expect(workflow.rootAgentPrompt).toBe("Root workflow prompt");
  expect(workflow.rootAgentTools).toEqual(new Set(["read", "task"]));
  expect(workflow.roleOverride("reviewer")).toEqual({
    name: "reviewer",
    systemPrompt: "Review with this rubric",
    tools: ["read"],
    maxIterations: 42,
    maxTokens: 12_000,
    maxToolCalls: 9,
    deadlineMs: 18 * 60_000,
  });
  const admitted = workflow.admit({ tier: "T1", taskShape: "Review the implementation." });
  expect(admitted.ok).toBe(true);
  if (admitted.ok) expect(admitted.report).toContain("Tier instructions: Keep the patch focused.");
});

test("workflow runtime preserves explicit unlimited budget overrides", () => {
  const document = createWorkflowSeed();
  const configured = {
    ...document,
    nodes: document.nodes.map((node) => node.id === "main"
      ? { ...node, data: { ...node.data, maxDepth: null, maxChildrenPerRun: null, maxBackgroundSubagents: null, maxTokens: null, maxToolCalls: null, deadlineMs: null } }
      : node.id === "general"
        ? { ...node, data: { ...node.data, maxTokens: null, maxToolCalls: null, deadlineMs: null } }
        : node),
  };
  const workflow = new WorkflowRuntime(configured);
  expect(workflow.agentLimits).toMatchObject({
    maxDepth: null,
    maxChildrenPerRun: null,
    maxBackgroundSubagents: null,
    maxTokens: null,
    maxToolCalls: null,
    deadlineMs: null,
  });
  expect(workflow.roleOverride("general")).toMatchObject({
    maxTokens: null,
    maxToolCalls: null,
    deadlineMs: null,
  });
});

test("workflow limit resolution distinguishes inheritance from unlimited", () => {
  expect(resolveWorkflowLimit(undefined, 10)).toBe(10);
  expect(resolveWorkflowLimit(4, 10)).toBe(4);
  expect(resolveWorkflowLimit(null, 10)).toBeUndefined();
});

test("requires the graph-bound role and independent closers for sequential gates", () => {
  const workflow = new WorkflowRuntime(createWorkflowSeed());
  workflow.admit({ tier: "T1", taskShape: "Implement and verify." });

  const wrongRole = workflow.applyGate({
    role: "reviewer",
    agentId: "reviewer-1",
    evidence: evidence(),
  });
  expect(wrongRole.verdict).toBe("none");

  const implementation = workflow.applyGate({
    role: "implementer",
    agentId: "agent-1",
    evidence: evidence(),
  });
  expect(implementation.verdict).toBe("pass");

  const sameAgent = workflow.applyGate({
    role: "reviewer",
    agentId: "agent-1",
    evidence: evidence({ filesChanged: [] }),
  });
  expect(sameAgent.verdict).toBe("none");

  const review = workflow.applyGate({
    role: "reviewer",
    agentId: "reviewer-1",
    evidence: evidence({
      filesChanged: [],
      findings: [{ severity: "minor", message: "Naming could improve." }],
    }),
  });
  expect(review.verdict).toBe("pass");

  const verification = workflow.applyGate({
    role: "verifier",
    agentId: "verifier-1",
    evidence: evidence({ filesChanged: [], commands: [{ argv: "bun test", exitCode: 0 }] }),
  });
  expect(verification.verdict).toBe("pass");
  expect(workflow.state?.completed).toBe(true);
  expect(workflow.frontier()).toBeNull();
});

test("T1 root mutation can close an implementer gate from observed host evidence", () => {
  const workflow = new WorkflowRuntime(createWorkflowSeed());
  workflow.admit({ tier: "T1", taskShape: "Implement the requested change." });

  expect(workflow.noteRootMutation("src/change.ts")).toContain("observed workspace mutation");
  expect(workflow.snapshot()?.lanes[0]?.gates.G4).toBe("passed");
  expect(workflow.noteRootMutation("src/another.ts")).toBeNull();
});

test("review findings and verifier commands drive evidence-based gate failures", () => {
  const workflow = new WorkflowRuntime(createWorkflowSeed());
  workflow.admit({ tier: "T1", taskShape: "Fix a bug." });
  workflow.noteRootMutation("src/change.ts");

  const criticalReview = workflow.applyGate({
    role: "reviewer",
    agentId: "reviewer-1",
    evidence: evidence({
      filesChanged: [],
      findings: [{ severity: "critical", message: "The change drops data." }],
    }),
  });
  expect(criticalReview.verdict).toBe("fail");
  expect(workflow.state?.lanes[0]?.gates).toMatchObject({ G4: "pending", G5: "pending", G6: "pending" });

  workflow.noteRootMutation("src/change.ts");
  workflow.applyGate({ role: "reviewer", agentId: "reviewer-2", evidence: evidence({ filesChanged: [] }) });
  const noCommands = workflow.applyGate({
    role: "verifier",
    agentId: "verifier-1",
    evidence: evidence({ filesChanged: [], commands: [] }),
  });
  expect(noCommands.verdict).toBe("fail");
});

test("T2 validates dependency DAGs and disjoint path ownership, then advances lanes", () => {
  const workflow = new WorkflowRuntime(createWorkflowSeed());
  expect(workflow.admit({
    tier: "T2",
    taskShape: "Split implementation and docs.",
    lanes: [
      { id: "code", objective: "Implement", ownedPaths: ["src/"] },
      { id: "tests", objective: "Add tests", ownedPaths: ["src/test/"] },
    ],
  }).ok).toBe(false);

  const cycle = workflow.admit({
    tier: "T2",
    taskShape: "Circular dependencies.",
    lanes: [
      { id: "a", objective: "A", dependsOn: ["b"] },
      { id: "b", objective: "B", dependsOn: ["a"] },
    ],
  });
  expect(cycle.ok).toBe(false);

  const admitted = workflow.admit({
    tier: "T2",
    taskShape: "Implement before documenting.",
    lanes: [
      { id: "code", objective: "Implement", ownedPaths: ["src/app.ts"] },
      { id: "docs", objective: "Document", ownedPaths: ["docs/"], dependsOn: ["code"] },
    ],
  });
  expect(admitted.ok).toBe(true);
  expect(workflow.state?.lanes.map((lane) => lane.status)).toEqual(["active", "queued"]);

  completeLane(workflow, "code", "code-agent");
  expect(workflow.state?.lanes.map((lane) => lane.status)).toEqual(["done", "active"]);
  completeLane(workflow, "docs", "docs-agent");
  expect(workflow.state?.completed).toBe(true);
});

test("failed gates loop to the configured gate and block after the repair limit", () => {
  const workflow = new WorkflowRuntime(createWorkflowSeed(), 1);
  workflow.admit({ tier: "T1", taskShape: "Fix the implementation." });
  workflow.noteRootMutation("src/change.ts");

  const failure = () => workflow.applyGate({
    role: "reviewer",
    agentId: `reviewer-${workflow.state?.lanes[0]?.repairCount}`,
    evidence: evidence({
      filesChanged: [],
      findings: [{ severity: "critical", message: "Still broken." }],
    }),
  });

  expect(failure().message).toContain("rework starts at 'G4'");
  workflow.noteRootMutation("src/change.ts");
  expect(failure().verdict).toBe("fail");
  expect(workflow.state?.lanes[0]?.status).toBe("blocked");
  expect(workflow.stalled).toBe(true);
  expect(workflow.shouldContinue).toBe(false);
});

test("workflow graph can remove the retry and T2 lane count limits", () => {
  const seed = createWorkflowSeed();
  const document = {
    ...seed,
    nodes: seed.nodes.map((node) => node.id === "main"
      ? { ...node, data: { ...node.data, maxWorkflowRepairs: null, maxWorkflowLanes: null } }
      : node),
  };
  const workflow = new WorkflowRuntime(document);
  const lanes = Array.from({ length: 7 }, (_, index) => ({
    id: `lane-${index + 1}`,
    objective: `Task ${index + 1}`,
  }));
  expect(workflow.admit({ tier: "T2", taskShape: "Use seven lanes.", lanes }).ok).toBe(true);

  const repairWorkflow = new WorkflowRuntime(document);
  repairWorkflow.admit({ tier: "T1", taskShape: "Keep repairing until verified." });
  for (let repair = 1; repair <= 6; repair += 1) {
    repairWorkflow.noteRootMutation(`src/change-${repair}.ts`);
    const outcome = repairWorkflow.applyGate({
      role: "reviewer",
      agentId: `reviewer-${repair}`,
      evidence: evidence({
        filesChanged: [],
        findings: [{ severity: "critical", message: "Still broken." }],
      }),
    });
    expect(outcome.verdict).toBe("fail");
    expect(repairWorkflow.state?.lanes[0]?.status).toBe("active");
  }
  expect(repairWorkflow.state?.lanes[0]?.repairCount).toBe(6);
});

test("a run freezes its graph and reset clears workflow state", () => {
  const document = createWorkflowSeed();
  const workflow = new WorkflowRuntime(document);
  workflow.admit({ tier: "T1", taskShape: "Make a change." });
  expect(workflow.setDocument(createWorkflowSeed("minimal"))).toBe(false);
  expect(workflow.state?.lanes[0]?.gateOrder).toEqual(["G4", "G5", "G6"]);

  workflow.reset();
  expect(workflow.active).toBe(false);
  expect(workflow.setDocument(createWorkflowSeed("minimal"))).toBe(true);
  expect(workflow.admit({ tier: "T1", taskShape: "This graph has no gates." }).ok).toBe(true);
  expect(workflow.state?.completed).toBe(true);
  expect(workflow.state?.lanes).toHaveLength(0);
  expect(DEFAULT_WORKFLOW_REPAIR_LIMIT).toBe(3);
});

function completeLane(workflow: WorkflowRuntime, laneId: string, agentPrefix: string): void {
  const implementation = workflow.applyGate({
    laneId,
    role: "implementer",
    agentId: `${agentPrefix}-impl`,
    evidence: evidence(),
  });
  expect(implementation.verdict).toBe("pass");
  expect(workflow.applyGate({
    laneId,
    role: "reviewer",
    agentId: `${agentPrefix}-review`,
    evidence: evidence({ filesChanged: [] }),
  }).verdict).toBe("pass");
  expect(workflow.applyGate({
    laneId,
    role: "verifier",
    agentId: `${agentPrefix}-verify`,
    evidence: evidence({ filesChanged: [] }),
  }).verdict).toBe("pass");
}
