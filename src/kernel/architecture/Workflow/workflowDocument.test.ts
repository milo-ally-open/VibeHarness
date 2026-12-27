import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWorkflowSeed,
  createWorkflowProfile,
  deleteWorkflowProfile,
  listWorkflowProfiles,
  renameWorkflowProfile,
  readWorkflowDocument,
  saveWorkflowDocument,
  validateWorkflowDocument,
  workflowDocumentPath,
} from "./workflowDocument.js";

const temporaryDirectories: string[] = [];
const previousConfigDir = process.env.VIBEHARNESS_CONFIG_DIR;

beforeEach(async () => {
  process.env.VIBEHARNESS_CONFIG_DIR = await makeDirectory("vibeharness-workflow-config-");
});

afterEach(async () => {
  if (previousConfigDir === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
  else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDir;
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function makeDirectory(prefix = "vibeharness-workflow-"): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

test("built-in workflow seeds are valid and provide editable canvas positions", () => {
  for (const profile of ["standard", "minimal", "complex"] as const) {
    const document = createWorkflowSeed(profile);
    expect(validateWorkflowDocument(document)).toEqual({ valid: true, errors: [] });
    expect(document.nodes.every((node) => node.position !== undefined)).toBe(true);
  }
  expect(createWorkflowSeed("minimal").nodes.some((node) => node.type === "gate")).toBe(false);
  const standard = createWorkflowSeed("standard");
  expect(standard.nodes.find((node) => node.id === "main")?.data.maxIterations).toBe(0);
  expect(standard.nodes.some((node) => node.id === "planner")).toBe(true);
  expect(standard.nodes.filter((node) => node.type === "gate").map((node) => node.id))
    .toEqual(["G4", "G5", "G6"]);
  const complex = createWorkflowSeed("complex");
  expect(complex.nodes.filter((node) => node.type === "gate").map((node) => node.id))
    .toEqual(["G0", "G1", "G2", "G3.5", "G4", "G5", "G6", "G7", "sweep", "goal-check"]);
  expect(complex.edges.filter((edge) => edge.type === "tier-gate" && edge.source === "T2")
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
    .map((edge) => edge.target))
    .toEqual(["G0", "G1", "G2", "G3.5", "G4", "G5", "G6", "G7", "sweep", "goal-check"]);
});

test("validates ids, edge endpoints, node data, loop targets, and finite canvas coordinates", () => {
  const document = createWorkflowSeed();
  const invalid = {
    ...document,
    nodes: [
      ...document.nodes,
      { ...document.nodes[0]!, position: { x: Number.NaN, y: 0 } },
      {
        id: "bad-gate",
        type: "gate",
        data: { id: "bad-gate", name: "Bad", onFail: "loop-to:missing" },
      },
    ],
    edges: [...document.edges, { id: "broken", source: "main", target: "missing" }],
  };
  const validation = validateWorkflowDocument(invalid);
  expect(validation.valid).toBe(false);
  expect(validation.errors.some((error) => error.includes("Duplicate node id"))).toBe(true);
  expect(validation.errors.some((error) => error.includes("finite numeric"))).toBe(true);
  expect(validation.errors.some((error) => error.includes("loop-to target"))).toBe(true);
  expect(validation.errors.some((error) => error.includes("target that does not exist"))).toBe(true);
});

test("validates workflow-level subagent limits and role budgets", () => {
  const document = createWorkflowSeed();
  const invalid = {
    ...document,
    nodes: document.nodes.map((node) => node.id === "main"
      ? { ...node, data: { ...node.data, maxDepth: -1 } }
      : node.id === "general"
        ? { ...node, data: { ...node.data, maxTokens: 12.5 } }
        : node),
  };

  const validation = validateWorkflowDocument(invalid);
  expect(validation.valid).toBe(false);
  expect(validation.errors.some((error) => error.includes("maxDepth"))).toBe(true);
  expect(validation.errors.some((error) => error.includes("maxTokens"))).toBe(true);
});

test("allows unlimited and high configurable workflow budgets", () => {
  const document = createWorkflowSeed();
  const configured = {
    ...document,
    nodes: document.nodes.map((node) => node.id === "main"
      ? { ...node, data: {
          ...node.data,
          maxDepth: null,
          maxChildrenPerRun: null,
          maxBackgroundSubagents: null,
          maxWorkflowLanes: null,
          maxWorkflowRepairs: null,
          maxParallelToolCalls: null,
          maxTokens: 5_000_000,
          maxToolCalls: 50_000,
          deadlineMs: null,
        } }
      : node.id === "general"
        ? { ...node, data: { ...node.data, maxTokens: null, maxToolCalls: null, deadlineMs: null } }
        : node),
  };
  expect(validateWorkflowDocument(configured)).toEqual({ valid: true, errors: [] });
});

test("allows an open-ended root Agent iteration count", () => {
  const document = createWorkflowSeed();
  const unlimited = {
    ...document,
    nodes: document.nodes.map((node) => node.id === "main"
      ? { ...node, data: { ...node.data, maxIterations: 0 } }
      : node),
  };
  expect(validateWorkflowDocument(unlimited)).toEqual({ valid: true, errors: [] });
  const invalid = {
    ...unlimited,
    nodes: unlimited.nodes.map((node) => node.id === "main"
      ? { ...node, data: { ...node.data, maxIterations: -1 } }
      : node),
  };
  expect(validateWorkflowDocument(invalid).errors.some((error) => error.includes("maxIterations")))
    .toBe(true);
});

test("accepts registered custom role ids while rejecting malformed role ids", () => {
  const document = createWorkflowSeed();
  const withRegisteredRole = {
    ...document,
    nodes: document.nodes.map((node) => node.type === "role"
      ? { ...node, data: { ...node.data, role: "workspace-reviewer" } }
      : node),
  };
  expect(validateWorkflowDocument(withRegisteredRole)).toEqual({ valid: true, errors: [] });

  const malformed = {
    ...withRegisteredRole,
    nodes: withRegisteredRole.nodes.map((node) => node.type === "role"
      ? { ...node, data: { ...node.data, role: "Workspace Reviewer" } }
      : node),
  };
  expect(validateWorkflowDocument(malformed).errors.some((error) =>
    error.includes("invalid role id"))).toBe(true);
});

test("graph structure permits removing gates because the edited graph defines policy", () => {
  const document = createWorkflowSeed();
  const pruned = {
    ...document,
    nodes: document.nodes.filter((node) => node.id !== "G6" && node.id !== "verifier"),
    edges: document.edges.filter((edge) => edge.source !== "G6" && edge.target !== "G6" && edge.target !== "verifier"),
  };
  expect(validateWorkflowDocument(pruned)).toEqual({ valid: true, errors: [] });
});

test("loads a default seed then saves globally without touching workspace .vibeharness", async () => {
  const workspace = await makeDirectory();
  const secondWorkspace = await makeDirectory();
  const defaultDocument = await readWorkflowDocument(workspace, "standard");
  const minimal = createWorkflowSeed("minimal");
  const saved = await saveWorkflowDocument(minimal, workspace, "minimal");

  expect(saved.metadata?.createdAt).toBeTruthy();
  expect(await readWorkflowDocument(workspace, "minimal")).toEqual(saved);
  expect(await readWorkflowDocument(secondWorkspace, "minimal")).toEqual(saved);
  const standardAfterSave = await readWorkflowDocument(workspace, "standard");
  expect(standardAfterSave.nodes).toEqual(defaultDocument.nodes);
  expect(standardAfterSave.edges).toEqual(defaultDocument.edges);
  expect(workflowDocumentPath(workspace, "minimal")).toContain(join("harness", "minimal.json"));
  expect(JSON.parse(await readFile(workflowDocumentPath(workspace, "minimal"), "utf8"))).toEqual(saved);
  await expect(stat(join(workspace, ".vibeharness"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("custom workflow profiles clone, list, rename, and delete globally across workspaces", async () => {
  const workspace = await makeDirectory();
  const secondWorkspace = await makeDirectory();
  const nonWritableOrMissingWorkspace = join(workspace, "does-not-exist");
  const created = await createWorkflowProfile(nonWritableOrMissingWorkspace, "My Review Flow", "complex");
  expect(created.profile).toMatch(/^custom-my-review-flow-[a-f0-9]{8}$/);
  expect(created.document.nodes.some((node) => node.id === "goal-check")).toBe(true);
  await expect(stat(join(nonWritableOrMissingWorkspace, ".vibeharness"))).rejects.toMatchObject({ code: "ENOENT" });

  expect(await listWorkflowProfiles(secondWorkspace)).toContainEqual({
    id: created.profile,
    name: "My Review Flow",
    builtin: false,
  });
  await renameWorkflowProfile(secondWorkspace, created.profile, "Team Approval Flow");
  expect(await listWorkflowProfiles(workspace)).toContainEqual({
    id: created.profile,
    name: "Team Approval Flow",
    builtin: false,
  });

  await expect(deleteWorkflowProfile(workspace, "standard")).rejects.toThrow("Built-in");
  expect(await deleteWorkflowProfile(workspace, created.profile)).toBe(true);
  await expect(readWorkflowDocument(workspace, created.profile)).rejects.toThrow("does not exist");
  expect(await listWorkflowProfiles(workspace).then((items) => items.map((item) => item.id)))
    .toEqual(["standard", "minimal", "complex"]);
});

test("reads legacy workspace-local harness documents as read-only fallback while writing updates globally", async () => {
  const workspace = await makeDirectory();
  const legacyDir = join(workspace, ".vibeharness", "harness");
  await mkdir(legacyDir, { recursive: true });
  const legacyDoc = {
    ...createWorkflowSeed("minimal"),
    metadata: { name: "Legacy Flow" },
  };
  await writeFile(join(legacyDir, "custom-legacy-1.json"), JSON.stringify(legacyDoc), "utf8");

  expect(await listWorkflowProfiles(workspace)).toContainEqual({
    id: "custom-legacy-1",
    name: "Legacy Flow",
    builtin: false,
  });
  const loaded = await readWorkflowDocument(workspace, "custom-legacy-1");
  expect(loaded.metadata?.name).toBe("Legacy Flow");

  const renamed = await renameWorkflowProfile(workspace, "custom-legacy-1", "Migrated Global Flow");
  expect(renamed.metadata?.name).toBe("Migrated Global Flow");
  expect(JSON.parse(await readFile(workflowDocumentPath(workspace, "custom-legacy-1"), "utf8")).metadata.name)
    .toBe("Migrated Global Flow");
});

test("rejects symlinked global and legacy workflow directories and documents", async () => {
  const workspace = await makeDirectory();
  const outside = await makeDirectory("vibeharness-workflow-outside-");
  await symlink(outside, join(workspace, ".vibeharness"), "junction");
  await expect(readWorkflowDocument(workspace)).rejects.toThrow("cannot be symbolic links");

  const secondWorkspace = await makeDirectory();
  const documentDirectory = join(secondWorkspace, ".vibeharness", "harness");
  await mkdir(documentDirectory, { recursive: true });
  await symlink(join(outside, "external.json"), join(documentDirectory, "standard.json"));
  await expect(readWorkflowDocument(secondWorkspace)).rejects.toThrow();

  const thirdWorkspace = await makeDirectory();
  const configDir = await makeDirectory("vibeharness-workflow-bad-config-");
  process.env.VIBEHARNESS_CONFIG_DIR = configDir;
  await mkdir(join(configDir, "VibeHarness"), { recursive: true });
  await symlink(outside, join(configDir, "VibeHarness", "harness"), "junction");
  await expect(readWorkflowDocument(thirdWorkspace)).rejects.toThrow("cannot be symbolic links");
});
