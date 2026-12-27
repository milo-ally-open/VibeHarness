import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addApprovalRule,
  createWorkflowSeed,
  readAgentArchitecture,
} from "@vibeharness/agent";
import { startServer } from "../server.js";

const temporaryDirectories: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(
  environmentKeys.map((key) => [key, process.env[key]]),
);

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("workflow routes load profile seeds, persist edits, and reject invalid documents", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-api-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const pendingApprovals = await fetch(`${baseUrl}/api/approvals/pending`);
    expect(pendingApprovals.status).toBe(200);
    expect(await pendingApprovals.json()).toEqual({ approvals: [] });

    const architecture = await readAgentArchitecture(workspace);
    const architectureResponse = await fetch(`${baseUrl}/api/architecture`);
    expect(architectureResponse.status).toBe(200);
    expect(await architectureResponse.json()).toEqual({ architecture });
    const savedArchitecture = await fetch(`${baseUrl}/api/architecture`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(architecture),
    });
    expect(savedArchitecture.status).toBe(200);
    expect(await savedArchitecture.json()).toEqual({ architecture });

    const seeded = await fetch(`${baseUrl}/api/workflow?profile=standard`);
    expect(seeded.status).toBe(200);
    const initial = await seeded.json() as {
      profile: string;
      document: ReturnType<typeof createWorkflowSeed>;
    };
    expect(initial.profile).toBe("standard");
    expect(initial.document.nodes.some((node) => node.id === "G4")).toBe(true);

    const edited = {
      ...initial.document,
      metadata: { ...initial.document.metadata, name: "API edited workflow" },
      nodes: initial.document.nodes.map((node) => node.id === "T1"
        ? { ...node, id: "T1-renamed", data: { ...node.data, id: "T1-renamed" } }
        : node),
      edges: initial.document.edges.map((edge) => ({
        ...edge,
        source: edge.source === "T1" ? "T1-renamed" : edge.source,
        target: edge.target === "T1" ? "T1-renamed" : edge.target,
      })),
    };
    const saved = await fetch(`${baseUrl}/api/workflow?profile=standard`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(edited),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      profile: "standard",
      document: { metadata: { name: "API edited workflow" } },
    });

    const reloaded = await fetch(`${baseUrl}/api/workflow?profile=standard`);
    const reloadedValue = await reloaded.json() as {
      document: ReturnType<typeof createWorkflowSeed>;
    };
    expect(reloadedValue.document.metadata?.name).toBe("API edited workflow");
    expect(reloadedValue.document.nodes.some((node) => node.id === "T1-renamed")).toBe(true);
    expect(reloadedValue.document.edges.some((edge) =>
      edge.source === "main" && edge.target === "T1-renamed",
    )).toBe(true);

    const resetPreview = await fetch(
      `${baseUrl}/api/workflow?profile=standard&seed=true`,
    );
    expect(resetPreview.status).toBe(200);
    const resetValue = await resetPreview.json() as {
      profile: string;
      document: ReturnType<typeof createWorkflowSeed>;
    };
    expect(resetValue.profile).toBe("standard");
    expect(resetValue.document.metadata?.name).toBe("standard");
    expect(resetValue.document.nodes[0]).toMatchObject({
      id: "main",
      data: { name: "标准 Agent" },
    });
    const afterPreview = await fetch(`${baseUrl}/api/workflow?profile=standard`);
    expect(await afterPreview.json()).toMatchObject({
      document: { metadata: { name: "API edited workflow" } },
    });

    const invalidSeed = await fetch(
      `${baseUrl}/api/workflow?profile=custom-nonexistent&seed=true`,
    );
    expect(invalidSeed.status).toBe(400);

    const selected = await fetch(`${baseUrl}/api/workflow/selection`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "chat-1", profile: "minimal" }),
    });
    expect(selected.status).toBe(200);
    expect(await selected.json()).toEqual({ sessionId: "chat-1", profile: "minimal" });

    const selection = await fetch(
      `${baseUrl}/api/workflow/selection?sessionId=${encodeURIComponent("chat-1")}`,
    );
    expect(selection.status).toBe(200);
    expect(await selection.json()).toEqual({ sessionId: "chat-1", profile: "minimal" });

    const listedProfiles = await fetch(`${baseUrl}/api/workflow/profiles`);
    expect(await listedProfiles.json()).toMatchObject({
      profiles: [
        { id: "standard", builtin: true },
        { id: "minimal", builtin: true },
        { id: "complex", builtin: true },
      ],
    });
    const workflowRoles = await fetch(`${baseUrl}/api/workflow/roles`);
    expect(workflowRoles.status).toBe(200);
    const availableRoles = (await workflowRoles.json() as {
      roles: Array<{ id: string; name: string }>;
    }).roles;
    expect(availableRoles).toContainEqual(expect.objectContaining({
      id: "general",
      name: "通用执行者",
    }));
    expect(availableRoles).toContainEqual(expect.objectContaining({
      id: "custom",
      name: "自定义角色",
    }));
    const reviewerTools = await fetch(`${baseUrl}/api/workflow/tools?role=reviewer`);
    expect(reviewerTools.status).toBe(200);
    expect(await reviewerTools.json()).toMatchObject({
      role: "reviewer",
      tools: [
        "calculate",
        "git",
        "glob",
        "grep",
        "list_dir",
        "memory_read",
        "read",
        "read_many",
        "web_fetch",
        "web_search",
      ],
    });
    const rootTools = await fetch(`${baseUrl}/api/workflow/tools?role=root`);
    expect(rootTools.status).toBe(200);
    const rootToolNames = (await rootTools.json() as { tools: string[] }).tools;
    expect(rootToolNames).toContain("task");
    expect(rootToolNames).toContain("enhance");
    expect(rootToolNames).toContain("write");
    const implementerTools = await fetch(`${baseUrl}/api/workflow/tools?role=implementer`);
    expect(implementerTools.status).toBe(200);
    const implementerToolNames = (await implementerTools.json() as { tools: string[] }).tools;
    expect(implementerToolNames).toContain("write");
    expect(implementerToolNames).not.toContain("task");

    const createdProfile = await fetch(`${baseUrl}/api/workflow/profiles`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Team Review", cloneFrom: "complex" }),
    });
    expect(createdProfile.status).toBe(201);
    const created = await createdProfile.json() as {
      profile: string;
      document: ReturnType<typeof createWorkflowSeed>;
    };
    expect(created.profile).toMatch(/^custom-team-review-[a-f0-9]{8}$/);
    expect(created.document.nodes.some((node) => node.id === "goal-check")).toBe(true);

    const renamedProfile = await fetch(`${baseUrl}/api/workflow/profiles`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: created.profile, name: "Review v2" }),
    });
    expect(renamedProfile.status).toBe(200);
    expect(await renamedProfile.json()).toMatchObject({
      profile: created.profile,
      document: { metadata: { name: "Review v2" } },
    });

    const protectedDelete = await fetch(`${baseUrl}/api/workflow/profiles?profile=standard`, {
      method: "DELETE",
    });
    expect(protectedDelete.status).toBe(400);
    const deletedProfile = await fetch(
      `${baseUrl}/api/workflow/profiles?profile=${encodeURIComponent(created.profile)}`,
      { method: "DELETE" },
    );
    expect(deletedProfile.status).toBe(200);
    expect(await deletedProfile.json()).toEqual({ deleted: true });
    const removedProfile = await fetch(
      `${baseUrl}/api/workflow?profile=${encodeURIComponent(created.profile)}`,
    );
    expect(removedProfile.status).toBe(400);

    const approvalRule = await addApprovalRule(workspace, {
      tool: "exec",
      kind: "command-prefix",
      value: "bun run test",
    });
    const listedRules = await fetch(`${baseUrl}/api/approval-rules`);
    expect(await listedRules.json()).toMatchObject({
      workspace,
      rules: [{ id: approvalRule.id, match: { value: "bun run test" } }],
    });
    const removedRule = await fetch(
      `${baseUrl}/api/approval-rules?id=${encodeURIComponent(approvalRule.id)}`,
      { method: "DELETE" },
    );
    expect(await removedRule.json()).toMatchObject({ removed: true });
    await addApprovalRule(workspace, {
      tool: "exec",
      kind: "command-exact",
      value: "bun run build",
    });
    const clearedRules = await fetch(`${baseUrl}/api/approval-rules?all=1`, {
      method: "DELETE",
    });
    expect(await clearedRules.json()).toMatchObject({ cleared: 1 });

    const invalidSelection = await fetch(`${baseUrl}/api/workflow/selection`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "chat-1", profile: "../../outside" }),
    });
    expect(invalidSelection.status).toBe(400);

    const invalid = await fetch(`${baseUrl}/api/workflow?profile=standard`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1, nodes: [], edges: [{ id: "bad", source: "x", target: "y" }] }),
    });
    expect(invalid.status).toBe(400);

    const invalidProfile = await fetch(`${baseUrl}/api/workflow?profile=../../outside`);
    expect(invalidProfile.status).toBe(400);
  } finally {
    await server.close();
  }
});

test("custom workflow profiles created in one workspace are globally visible in another without writing workspace .vibeharness", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-cross-ws-"));
  temporaryDirectories.push(root);
  const workspaceA = join(root, "workspace-a");
  const workspaceB = join(root, "workspace-b");
  await mkdir(workspaceA);
  await mkdir(workspaceB);
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspaceA;
  const serverA = await startServer({ port: 0 });
  let createdProfileId = "";
  try {
    const createResponse = await fetch(`http://127.0.0.1:${serverA.port}/api/workflow/profiles`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Global Architect", cloneFrom: "standard" }),
    });
    expect(createResponse.status).toBe(201);
    const created = await createResponse.json() as { profile: string };
    createdProfileId = created.profile;
    await expect(stat(join(workspaceA, ".vibeharness"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await serverA.close();
  }

  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspaceB;
  const serverB = await startServer({ port: 0 });
  try {
    const listResponse = await fetch(`http://127.0.0.1:${serverB.port}/api/workflow/profiles`);
    expect(listResponse.status).toBe(200);
    const listed = await listResponse.json() as {
      profiles: Array<{ id: string; name: string; builtin: boolean }>;
    };
    expect(listed.profiles).toContainEqual({
      id: createdProfileId,
      name: "Global Architect",
      builtin: false,
    });

    const docResponse = await fetch(
      `http://127.0.0.1:${serverB.port}/api/workflow?profile=${encodeURIComponent(createdProfileId)}`,
    );
    expect(docResponse.status).toBe(200);
    const loaded = await docResponse.json() as { document: { metadata?: { name?: string } } };
    expect(loaded.document.metadata?.name).toBe("Global Architect");
    await expect(stat(join(workspaceB, ".vibeharness"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await serverB.close();
  }
});
