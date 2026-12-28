import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import { learningRootFor, listLearnedSkills } from "../../context/Learning/store.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { distillSkill } from "./distillSkillTool.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("distill_skill saves a validated project skill in the current workspace by default and supports spec and enhance", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-distill-skill-"));
  const workspace = join(root, "workspace");
  const homeDirectory = join(root, "home");
  await mkdir(workspace, { recursive: true });
  await mkdir(homeDirectory, { recursive: true });
  temporaryDirectories.push(root);

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "distill-skill-test.catalog", version: "1" }) },
      { plugin: distillSkill, config: { workspaceRoot: workspace, homeDirectory } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const result = await catalog.execute(
      "distill_skill",
      {
        name: "verify-windows-build",
        description: "Verify build and test boundaries after TypeScript changes",
        content: "## When\nAfter editing TypeScript files.\n\n## Steps\n1. Run `bun run test`.",
        reason: "Distilled from active session",
      },
      { runId: "distill-1", sessionId: "distill-1" },
      "task",
    );

    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("Distilled project skill 'verify-windows-build'");
    const projectSkills = await listLearnedSkills(learningRootFor("project", workspace, homeDirectory));
    expect(projectSkills).toHaveLength(1);
    expect(projectSkills[0]).toMatchObject({
      name: "verify-windows-build",
      description: "Verify build and test boundaries after TypeScript changes",
    });

    const rejectedUserScope = await catalog.execute("distill_skill", {
      scope: "user",
      name: "cross-workspace-skill",
      description: "Must not become globally available",
      content: "## Steps\nThis must remain workspace-local.",
    }, { runId: "distill-user-scope", sessionId: "distill-user-scope" }, "task");
    expect(rejectedUserScope.isError).toBe(true);
    expect(await listLearnedSkills(learningRootFor("user", workspace, homeDirectory))).toEqual([]);

    const authoredDir = join(workspace, ".vibeharness", "skills", "authored-skill");
    await mkdir(authoredDir, { recursive: true });
    await writeFile(join(authoredDir, "SKILL.md"), "---\nname: authored-skill\ndescription: Existing skill\n---\nKeep me.\n");
    const collision = await catalog.execute(
      "distill_skill",
      {
        scope: "project",
        name: "authored-skill",
        description: "Should not overwrite authored skill",
        content: "## Steps\nAttempted override.",
      },
      { runId: "distill-collision", sessionId: "distill-collision" },
      "task",
    );
    expect(collision.isError).toBe(true);
    expect(collision.content).toContain("handwritten skill");

    const enhanced = await catalog.execute("enhance", {
      tool: "distill_skill",
      change: { operation: "set_max_content_characters", value: 250 },
    }, { runId: "distill-enhance", sessionId: "distill-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "distill_skill" }, {
      runId: "distill-spec",
      sessionId: "distill-spec",
    }, "meta");
    const rejected = await catalog.execute("distill_skill", {
      name: "oversized-skill",
      description: "Too long after enhance limit",
      content: "a".repeat(300),
    }, { runId: "distill-limit", sessionId: "distill-limit" }, "task");

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxContentCharacters: 250 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("250-character limit");
  } finally {
    await runtime.dispose();
  }
});
