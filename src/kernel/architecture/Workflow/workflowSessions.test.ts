import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import { admitTool } from "../../tools/AdmitTool/admitTool.js";
import { persistentSessions } from "../../context/Sessions/sessions.js";
import { WorkflowSessionToken, workflowSessions } from "./workflowSessions.js";
import { createWorkflowSeed, saveWorkflowDocument } from "./workflowDocument.js";
import { enhance } from "../../tools/EnhanceTool/enhanceTool.js";
import { spec } from "../../tools/SpecTool/specTool.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("T2 lane controls have no hidden six-lane cap", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-admit-program-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const seed = createWorkflowSeed();
  await saveWorkflowDocument({
    ...seed,
    nodes: seed.nodes.map((node) => node.id === "main"
      ? { ...node, data: { ...node.data, maxWorkflowLanes: null } }
      : node),
  }, workspace, "standard");
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "workflow-admit-program.catalog", version: "1" }) },
      { plugin: workflowSessions, config: { workspaceRoot: workspace } },
      { plugin: admitTool },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const service = runtime.get(WorkflowSessionToken);
    await service.selectProfile("parent-session", "standard");
    const catalog = runtime.get(ToolCatalogToken);
    const context = { runId: "admit-program", sessionId: "admit-program" };
    const enhanced = await catalog.execute("enhance", {
      tool: "admit",
      change: { operation: "set_max_lanes", value: 1 },
    }, context, "meta");
    const inspected = await catalog.execute("spec", { tool: "admit" }, context, "meta");
    const rejected = await catalog.execute("admit", {
      tier: "T2",
      taskShape: "Split into independent lanes.",
      lanes: [
        { id: "first", objective: "First lane." },
        { id: "second", objective: "Second lane." },
      ],
    }, context);

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxLanes: 1 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("at most 1 lanes");
    expect((await runtime.get(WorkflowSessionToken).get(context.sessionId)).needsAdmission).toBe(true);

    const raised = await catalog.execute("enhance", {
      tool: "admit",
      change: { operation: "set_max_lanes", value: 7 },
    }, context, "meta");
    const sevenLanes = await catalog.execute("admit", {
      tier: "T2",
      taskShape: "Split into seven independent lanes.",
      lanes: Array.from({ length: 7 }, (_, index) => ({
        id: `lane-${index + 1}`,
        objective: `Complete independent lane ${index + 1}.`,
      })),
    }, context);
    expect(raised.isError).not.toBe(true);
    expect(sevenLanes.isError).not.toBe(true);
    expect(sevenLanes.content).toContain("Workflow admitted (T2, 7 lanes)");
    expect((await runtime.get(WorkflowSessionToken).get(context.sessionId)).needsAdmission).toBe(false);
  } finally {
    await runtime.dispose();
  }
});

test("mutating tools are never locked behind admit and context auto-activates human-configured workflows", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-session-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "workflow-session-test.catalog", version: "1" }) },
      { plugin: workflowSessions, config: { workspaceRoot: workspace } },
    ],
  });

  const service = runtime.get(WorkflowSessionToken);
  expect(await service.selectedProfile("session-1")).toBe("standard");
  expect(await service.beforeToolCall("session-1", "write")).toBeUndefined();
  expect(await service.beforeToolCall("session-1", "read")).toBeUndefined();

  await service.selectProfile("session-2", "standard");
  const workflow2 = await service.get("session-2");
  expect(workflow2.needsAdmission).toBe(true);
  expect(await service.beforeToolCall("session-2", "write")).toBeUndefined();
  const frontier = await service.context("session-2");
  expect(frontier).toContain("Active workflow (T1)");
  expect(workflow2.needsAdmission).toBe(false);
  await runtime.dispose();
});

test("T2 admission rejects overlapping lane ownership", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-session-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "workflow-session-t2.catalog", version: "1" }) },
      { plugin: workflowSessions, config: { workspaceRoot: workspace } },
      { plugin: admitTool },
    ],
  });

  await runtime.get(WorkflowSessionToken).selectProfile("session-2", "standard");
  const result = await runtime.get(ToolCatalogToken).execute("admit", {
    tier: "T2",
    taskShape: "Split the task across independent lanes.",
    lanes: [
      { id: "left", objective: "Own the module", ownedPaths: ["src/module"] },
      { id: "right", objective: "Own its tests", ownedPaths: ["src/module/test"] },
    ],
  }, {
    runId: "run-2",
    sessionId: "session-2",
  });

  expect(result.isError).toBe(true);
  expect(result.content).toContain("overlap");
  expect((await runtime.get(WorkflowSessionToken).get("session-2")).needsAdmission).toBe(true);
  await runtime.dispose();
});

test("a child session shares its parent's admitted workflow instead of starting a second one", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-child-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const runtime = await createRuntime({
    plugins: [{ plugin: workflowSessions, config: { workspaceRoot: workspace } }],
  });
  const service = runtime.get(WorkflowSessionToken);

  try {
    const parent = await service.get("parent");
    expect(parent.admit({ tier: "T1", taskShape: "Implement a workflow task." }).ok).toBe(true);
    const unlink = service.linkSubagent("child", "parent");
    expect(service.isSubagentSession("child")).toBe(true);
    expect(await service.get("child")).toBe(parent);
    expect(await service.beforeToolCall("child", "write")).toBeUndefined();
    expect(await service.context("child")).toContain("already active workflow");
    unlink();
    expect(service.isSubagentSession("child")).toBe(false);
    expect(await service.beforeToolCall("child", "write")).toBeUndefined();
  } finally {
    await runtime.dispose();
  }
});

test("a session can select a profile before admission but not during an active run", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-profile-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const runtime = await createRuntime({
    plugins: [{ plugin: workflowSessions, config: { workspaceRoot: workspace } }],
  });
  const service = runtime.get(WorkflowSessionToken);

  try {
    const workflow = await service.get("profile-session");
    expect(await service.selectProfile("profile-session", "minimal")).toBe(true);
    expect(workflow.admit({ tier: "T1", taskShape: "Explain a small change." }).ok).toBe(true);
    expect(workflow.state?.completed).toBe(true);
    expect(workflow.state?.lanes).toHaveLength(0);

    expect(await service.selectProfile("profile-session", "standard")).toBe(true);
    expect(workflow.admit({ tier: "T1", taskShape: "Implement a small change." }).ok).toBe(true);
    expect(workflow.active).toBe(true);
    expect(await service.selectProfile("profile-session", "minimal")).toBe(false);
    expect(workflow.state?.lanes[0]?.gateOrder).toEqual(["G4", "G5", "G6"]);
  } finally {
    await runtime.dispose();
  }
});

test("selected workflow profile survives runtime recreation with the persistent session store", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-profile-persist-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  const sessionDirectory = join(root, "sessions");
  await mkdir(workspace);

  const firstRuntime = await createRuntime({
    plugins: [
      { plugin: persistentSessions, config: { directory: sessionDirectory } },
      { plugin: workflowSessions, config: { workspaceRoot: workspace } },
    ],
  });
  try {
    expect(await firstRuntime.get(WorkflowSessionToken)
      .selectProfile("persistent-profile-session", "minimal")).toBe(true);
  } finally {
    await firstRuntime.dispose();
  }

  const secondRuntime = await createRuntime({
    plugins: [
      { plugin: persistentSessions, config: { directory: sessionDirectory } },
      { plugin: workflowSessions, config: { workspaceRoot: workspace } },
    ],
  });
  try {
    const service = secondRuntime.get(WorkflowSessionToken);
    const workflow = await service.get("persistent-profile-session");
    expect(workflow.admit({ tier: "T1", taskShape: "Run with the persisted graph." }).ok).toBe(true);
    expect(workflow.state?.completed).toBe(true);
    expect(workflow.state?.lanes).toHaveLength(0);
  } finally {
    await secondRuntime.dispose();
  }
});

test("profile edits refresh idle sessions and defer active sessions until the next run", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-reload-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const runtime = await createRuntime({
    plugins: [{ plugin: workflowSessions, config: { workspaceRoot: workspace } }],
  });
  const service = runtime.get(WorkflowSessionToken);

  try {
    const document = createWorkflowSeed("standard");
    const withPrompt = (prompt: string) => ({
      ...document,
      nodes: document.nodes.map((node) => node.id === "main"
        ? { ...node, data: { ...node.data, systemPrompt: prompt } }
        : node),
    });
    await saveWorkflowDocument(withPrompt("Initial prompt"), workspace, "standard");
    await service.selectProfile("idle-session", "standard");
    const idle = await service.get("idle-session");
    expect(idle.rootAgentPrompt).toBe("Initial prompt");

    await saveWorkflowDocument(withPrompt("Updated prompt"), workspace, "standard");
    await expect(service.reloadProfile("standard")).resolves.toEqual({
      updatedSessions: 1,
      deferredSessions: 0,
    });
    expect(idle.rootAgentPrompt).toBe("Updated prompt");

    const active = await service.get("active-session");
    expect(active.admit({ tier: "T1", taskShape: "Run with a frozen workflow graph." }).ok).toBe(true);
    expect(active.active).toBe(true);
    await saveWorkflowDocument(withPrompt("Next run prompt"), workspace, "standard");
    await expect(service.reloadProfile("standard")).resolves.toEqual({
      updatedSessions: 1,
      deferredSessions: 1,
    });
    expect(active.rootAgentPrompt).toBe("Updated prompt");

    active.reset();
    expect(await service.get("active-session")).toBe(active);
    expect(active.rootAgentPrompt).toBe("Next run prompt");
  } finally {
    await runtime.dispose();
  }
});
