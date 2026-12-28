import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWorkspaceInstructionLoader,
  instructionSourceSignature,
  loadWorkspaceInstructions,
} from "./instructions.js";
import { memoryDirectoryFor, saveMemory } from "../Memory/memory.js";
import {
  learningRootFor,
  setSkillStatus,
  writeLearnedSkill,
  writeProfile,
} from "../Learning/store.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function makeWorkspace(): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-instructions-"));
  temporaryDirectories.push(workspace);
  return workspace;
}

test("loads project guidance and referenced files in documented precedence order", async () => {
  const workspace = await makeWorkspace();
  await mkdir(join(workspace, ".vibeharness"), { recursive: true });
  await writeFile(join(workspace, "AGENTS.md"), "Root guidance.\n@style.md");
  await writeFile(join(workspace, ".vibeharness", "AGENTS.md"), "VibeHarness guidance.");
  await writeFile(join(workspace, "CLAUDE.md"), "Claude guidance.");
  await writeFile(join(workspace, "style.md"), "Included formatting guidance.");

  const instructions = await loadWorkspaceInstructions(workspace);
  expect(instructions).toContain("do not override tool approval");
  expect(instructions).toContain("## Memory");
  expect(instructions).toContain("Root guidance.");
  expect(instructions).toContain("VibeHarness guidance.");
  expect(instructions).toContain("Claude guidance.");
  expect(instructions).toContain("Included formatting guidance.");
  expect(instructions!.indexOf("Root guidance.")).toBeLessThan(
    instructions!.indexOf("VibeHarness guidance."),
  );
  expect(instructions!.indexOf("VibeHarness guidance.")).toBeLessThan(
    instructions!.indexOf("Claude guidance."),
  );
});

test("injects the memory guide when the workspace has no local guidance", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);

  const instructions = await loadWorkspaceInstructions(workspace, homeDirectory);
  expect(instructions).toContain("## Memory");
  expect(instructions).toContain("memory_write");
  expect(instructions).not.toContain("<!-- source:");
});

test("the saved-context switch immediately gates and restores all persisted context", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);
  await writeFile(join(workspace, "AGENTS.md"), "Workspace rule: use the approved build command.");
  await saveMemory(memoryDirectoryFor("project", workspace, homeDirectory), "workspace-build", {
    description: "Build workflow",
    content: "Use the approved build command.",
  });
  await writeProfile(learningRootFor("project", workspace, homeDirectory), {
    version: 1,
    updatedAt: "",
    traits: [{
      dimension: "coding_style",
      statement: "Prefer small modules.",
      confidence: 0.9,
      evidence: [],
      lastConfirmed: "2026-12-13",
      status: "active",
    }],
  });
  await writeLearnedSkill(learningRootFor("project", workspace, homeDirectory), {
    name: "typecheck-recovery",
    description: "Recover from typecheck errors.",
    content: "Inspect diagnostics first.",
    scope: "project",
    actor: "learner",
  });
  let enabled = true;
  const load = createWorkspaceInstructionLoader(
    workspace,
    homeDirectory,
    undefined,
    undefined,
    () => enabled,
  );

  const initiallyEnabled = await load();
  expect(initiallyEnabled).toContain("## Memory");
  expect(initiallyEnabled).toContain("Workspace rule: use the approved build command.");
  expect(initiallyEnabled).toContain("Prefer small modules.");
  expect(initiallyEnabled).toContain("typecheck-recovery");

  enabled = false;
  const disabled = await load();
  expect(disabled).not.toContain("## Memory");
  expect(disabled).not.toContain("Workspace rule: use the approved build command.");
  expect(disabled).not.toContain("Prefer small modules.");
  expect(disabled).not.toContain("typecheck-recovery");
  expect(disabled).toContain("Saved context is disabled by the user");
  expect(disabled).toContain("## Execution Environment");

  enabled = true;
  const restored = await load();
  expect(restored).toContain("## Memory");
  expect(restored).toContain("Workspace rule: use the approved build command.");
  expect(restored).toContain("Prefer small modules.");
  expect(restored).toContain("typecheck-recovery");
});

test("loads user and project preferences after workspace rules", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);
  await writeFile(join(workspace, "AGENTS.md"), "Project rules take precedence.");
  const trait = (statement: string) => ({
    dimension: "coding_style" as const,
    statement,
    confidence: 0.9,
    evidence: [],
    lastConfirmed: "2026-12-13",
    status: "active" as const,
  });
  await writeProfile(learningRootFor("user", workspace, homeDirectory), {
    version: 1,
    updatedAt: "",
    traits: [trait("Use concise explanations.")],
  });
  await writeProfile(learningRootFor("project", workspace, homeDirectory), {
    version: 1,
    updatedAt: "",
    traits: [trait("Prefer explicit error handling.")],
  });

  const instructions = await loadWorkspaceInstructions(workspace, homeDirectory);
  expect(instructions).toContain("Use concise explanations.");
  expect(instructions).toContain("Prefer explicit error handling.");
  expect(instructions!.indexOf("Project rules take precedence.")).toBeLessThan(
    instructions!.indexOf("## Learned preferences"),
  );
});

test("indexes project and user skills after workspace rules and learned preferences", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);
  await writeFile(join(workspace, "AGENTS.md"), "Workspace instructions.");
  const projectRoot = learningRootFor("project", workspace, homeDirectory);
  const userRoot = learningRootFor("user", workspace, homeDirectory);
  await writeLearnedSkill(projectRoot, {
    name: "typecheck-recovery",
    description: "Recover from the project's typecheck failures.",
    content: "Read the diagnostic output before editing.",
    scope: "project",
    actor: "learner",
  });
  await writeLearnedSkill(userRoot, {
    name: "writing-style",
    description: "User writing preferences.",
    content: "Prefer concise responses.",
    scope: "user",
    actor: "learner",
  });

  const instructions = await loadWorkspaceInstructions(workspace, homeDirectory);
  expect(instructions).toContain("Available skills");
  expect(instructions).toContain("typecheck-recovery");
  // Distilled skills are workspace-scoped. A legacy/global learned skill must not
  // leak into another workspace's skill index.
  expect(instructions).not.toContain("writing-style");
  expect(instructions!.indexOf("Workspace instructions.")).toBeLessThan(
    instructions!.indexOf("Available skills"),
  );

  await setSkillStatus(projectRoot, "typecheck-recovery", "retired");
  const afterRetirement = await loadWorkspaceInstructions(workspace, homeDirectory);
  expect(afterRetirement).not.toContain("typecheck-recovery");
  expect(afterRetirement).not.toContain("writing-style");
});

test("indexes built-in skills and reloads cached instructions when a built-in changes", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  const builtinDirectory = join(workspace, "packaged", "builtin-skills");
  const builtinFile = join(builtinDirectory, "review", "SKILL.md");
  await mkdir(homeDirectory);
  await mkdir(join(builtinDirectory, "review"), { recursive: true });
  await writeFile(builtinFile,
    "---\nname: review\ndescription: Review procedure v1\n---\nRead the diff carefully.");
  const load = createWorkspaceInstructionLoader(workspace, homeDirectory, builtinDirectory);

  const initial = await load();
  expect(initial).toContain("Review procedure v1");
  expect(initial).toContain(builtinFile);

  await writeFile(builtinFile,
    "---\nname: review\ndescription: Review procedure updated\n---\nRead the diff carefully.");
  const updated = await load();
  expect(updated).toContain("Review procedure updated");
  expect(updated).not.toContain("Review procedure v1");
});

test("does not load an instruction include that escapes through a symlink", async () => {
  const workspace = await makeWorkspace();
  const outside = await mkdtemp(join(tmpdir(), "vibeharness-guidance-outside-"));
  temporaryDirectories.push(outside);
  await writeFile(join(outside, "private.md"), "Secret instructions.");
  await writeFile(join(workspace, "AGENTS.md"), "@linked.md");
  try {
    await symlink(join(outside, "private.md"), join(workspace, "linked.md"));
  } catch {
    return;
  }

  const instructions = await loadWorkspaceInstructions(workspace);
  expect(instructions).not.toContain("Secret instructions.");
});

test("includes nearby ancestor AGENTS.md files but stops at the supplied home directory", async () => {
  const parent = await makeWorkspace();
  const workspace = join(parent, "project");
  const homeDirectory = await mkdtemp(join(tmpdir(), "vibeharness-home-"));
  temporaryDirectories.push(homeDirectory);
  await mkdir(workspace);
  await writeFile(join(parent, "AGENTS.md"), "Parent guidance.");
  await writeFile(join(homeDirectory, "AGENTS.md"), "Home guidance must be excluded.");

  const instructions = await loadWorkspaceInstructions(workspace, homeDirectory);
  expect(instructions).toContain("Parent guidance.");
  expect(instructions).not.toContain("Home guidance must be excluded.");
});

test("caps injected project instructions to the configured token budget", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);
  await writeFile(join(workspace, "AGENTS.md"), "规则".repeat(5_000));

  const instructions = await loadWorkspaceInstructions(workspace, homeDirectory);
  expect(instructions).toContain("workspace instructions truncated");
  expect(instructions!.length).toBeLessThan(5_000);
});

test("instruction source signatures track included and nested instruction files", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);
  await mkdir(join(workspace, ".vibeharness", "rules"), { recursive: true });
  await writeFile(join(workspace, "AGENTS.md"), "Workspace rules.\n@style.md");
  await writeFile(join(workspace, "style.md"), "Use tabs.");
  await writeFile(
    join(workspace, ".vibeharness", "rules", "review.md"),
    "Review rule: check edge cases.",
  );

  const initial = await instructionSourceSignature(workspace, homeDirectory);
  expect(await instructionSourceSignature(workspace, homeDirectory)).toBe(initial);
  await writeFile(join(workspace, "style.md"), "Use spaces consistently.");
  const afterIncludeChange = await instructionSourceSignature(workspace, homeDirectory);
  expect(afterIncludeChange).not.toBe(initial);

  await writeFile(
    join(workspace, ".vibeharness", "rules", "review.md"),
    "Review rule: check every important edge case.",
  );
  expect(await instructionSourceSignature(workspace, homeDirectory))
    .not.toBe(afterIncludeChange);
});

test("cached workspace instructions reload after an included file changes", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);
  await writeFile(
    join(workspace, "AGENTS.md"),
    "Workspace rules.\n@style.md\n@future.md",
  );
  await writeFile(join(workspace, "style.md"), "Use tabs.");
  const load = createWorkspaceInstructionLoader(workspace, homeDirectory);

  const initial = await load();
  expect(initial).toContain("Use tabs.");
  expect(initial).not.toContain("Fresh include.");
  expect(await load()).toBe(initial);

  await writeFile(join(workspace, "future.md"), "Fresh include.");
  const afterCreate = await load();
  expect(afterCreate).toContain("Fresh include.");

  await writeFile(join(workspace, "style.md"), "Use spaces consistently.");
  const refreshed = await load();
  expect(refreshed).toContain("Use spaces consistently.");
  expect(refreshed).not.toContain("Use tabs.");
});

test("includes host OS and default shell guidance in loaded instructions", async () => {
  const workspace = await makeWorkspace();
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);
  const instructions = await loadWorkspaceInstructions(workspace, homeDirectory);
  expect(instructions).toContain("## Execution Environment");
  expect(instructions).toContain("Host environment: OS=");
  expect(instructions).toContain("DefaultShell=");
});
