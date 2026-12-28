import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { learningRootFor, setSkillStatus, writeLearnedSkill } from "../Learning/store.js";
import { loadSkillIndex, userSkillReadRoots } from "./skills.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function createRoots() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-skills-"));
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  directories.push(root);
  await mkdir(workspace);
  await mkdir(home);
  return { workspace, home };
}

async function writeAuthoredSkill(
  owner: string,
  name: string,
  metadata: string,
  body: string,
): Promise<void> {
  const directory = join(owner, ".vibeharness", "skills", name);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "SKILL.md"), `---\n${metadata}\n---\n${body}`);
}

test("indexes global authored skills and workspace learned skills without global learned skills", async () => {
  const { workspace, home } = await createRoots();
  await writeAuthoredSkill(
    workspace,
    "shared",
    "name: shared\ndescription: Project authored skill",
    "project body",
  );
  await writeAuthoredSkill(
    workspace,
    "project-only",
    "name: project-only\ndescription: Project only workflow",
    "project only body",
  );
  await writeAuthoredSkill(
    home,
    "shared",
    "name: shared\ndescription: Global authored skill wins",
    "global shared body",
  );
  await writeAuthoredSkill(
    home,
    "global-guide",
    "name: global-guide\ndescription: A user-wide workflow",
    "global body",
  );
  await writeLearnedSkill(learningRootFor("project", workspace, home), {
    name: "shared",
    description: "Learned duplicate must lose",
    content: "learned duplicate body",
    scope: "project",
    actor: "learner",
  });
  await writeLearnedSkill(learningRootFor("user", workspace, home), {
    name: "release-check",
    description: "A learned release checklist",
    content: "Run the release checks.",
    scope: "user",
    actor: "learner",
  });

  const index = await loadSkillIndex(workspace, home);
  expect(index.count).toBe(3);
  expect(index.text).toContain("Global authored skill wins");
  expect(index.text).not.toContain("Project authored skill");
  expect(index.text).toContain("Project only workflow");
  expect(index.text).not.toContain("Learned duplicate must lose");
  expect(index.text).toContain(".vibeharness/skills/project-only/SKILL.md");
  expect(index.text).toContain(join(home, ".vibeharness", "skills", "global-guide", "SKILL.md"));
  expect(index.text).not.toContain("A learned release checklist");
});

test("learned skills are visible only from the workspace that owns them", async () => {
  const { workspace, home } = await createRoots();
  const otherWorkspace = join(dirname(workspace), "other-workspace");
  await mkdir(otherWorkspace);
  await writeLearnedSkill(learningRootFor("project", workspace, home), {
    name: "workspace-alpha-only",
    description: "A procedure learned in Alpha",
    content: "Only Alpha should load this procedure.",
    scope: "project",
    actor: "learner",
  });

  const alpha = await loadSkillIndex(workspace, home);
  const beta = await loadSkillIndex(otherWorkspace, home);
  expect(alpha.text ?? "").toContain("A procedure learned in Alpha");
  expect(beta.text ?? "").not.toContain("A procedure learned in Alpha");
});

test("omits retired learned skills and inlines bounded always-on authored skills", async () => {
  const { workspace, home } = await createRoots();
  const alwaysBody = "Always run the local checks before reporting success.\n" + "x".repeat(5_000);
  await writeAuthoredSkill(
    workspace,
    "always-guide",
    "name: always-guide\ndescription: Always include these instructions\nalways: true",
    alwaysBody,
  );
  const learningRoot = learningRootFor("project", workspace, home);
  await writeLearnedSkill(learningRoot, {
    name: "retired-guide",
    description: "Should not be indexed",
    content: "retired content",
    scope: "project",
    actor: "learner",
  });
  await setSkillStatus(learningRoot, "retired-guide", "retired");

  const index = await loadSkillIndex(workspace, home);
  expect(index.count).toBe(1);
  expect(index.text).toContain("Skill details (always-on)");
  expect(index.text).toContain("Always run the local checks");
  expect(index.text).toContain('[skill "always-guide" truncated]');
  expect(index.text!.length).toBeLessThan(5_000);
  expect(index.text).not.toContain("retired-guide");
});

test("indexes packaged built-ins after project and user sources", async () => {
  const { workspace, home } = await createRoots();
  const builtin = join(workspace, "..", "builtin-skills");
  const builtinShared = join(builtin, "shared");
  const builtinOnly = join(builtin, "builtin-only");
  await mkdir(builtinShared, { recursive: true });
  await mkdir(builtinOnly, { recursive: true });
  await writeFile(join(builtinShared, "SKILL.md"),
    "---\nname: shared\ndescription: Built-in duplicate\n---\nBuilt-in body");
  await writeFile(join(builtinOnly, "SKILL.md"),
    "---\nname: builtin-only\ndescription: Packaged procedure\n---\nRead-only body");
  await writeAuthoredSkill(
    workspace,
    "shared",
    "name: shared\ndescription: Workspace procedure",
    "Workspace body",
  );

  const result = await loadSkillIndex(workspace, home, builtin);
  expect(result.count).toBe(2);
  expect(result.text).toContain("Workspace procedure");
  expect(result.text).toContain("Packaged procedure");
  expect(result.text).not.toContain("Built-in duplicate");
});

test("limits user skill read roots and rejects a symlinked skill root", async () => {
  const { home } = await createRoots();
  const skillsDirectory = join(home, ".vibeharness", "skills");
  await mkdir(skillsDirectory, { recursive: true });
  expect(await userSkillReadRoots(home)).toContain(skillsDirectory);

  const outside = await mkdtemp(join(tmpdir(), "vibeharness-skills-outside-"));
  directories.push(outside);
  await rm(skillsDirectory, { recursive: true, force: true });
  await mkdir(join(home, ".vibeharness"), { recursive: true });
  try {
    await symlink(outside, skillsDirectory, process.platform === "win32" ? "junction" : "dir");
  } catch {
    return;
  }
  expect(await userSkillReadRoots(home)).not.toContain(outside);
});
