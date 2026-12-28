import { afterEach, expect, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ModelProviderToken,
  createRuntime,
  definePlugin,
  type ConversationMessage,
  type ModelProvider,
  type ModelRequest,
} from "@vibeharness/sdk";
import { createTurnTrace, recordToolCall } from "./signals.js";
import { learning, LearningServiceToken } from "./module.js";
import { cleanLearningOps } from "./learner.js";
import {
  learningRootFor,
  readGuidelines,
  readLearnedSkill,
  listLearnedSkills,
  writeLearnedSkill,
  readLedger,
  readOutcomes,
  readProfile,
  readState,
} from "./store.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })),
  );
});

function createProvider(
  respond: (request: ModelRequest) => string,
  onRequest?: (request: ModelRequest) => void,
): ModelProvider {
  return {
    id: "learning-test-provider",
    async listModels() { return []; },
    async resolveModel(model) {
      return { id: model, displayName: model, provider: this.id };
    },
    async *generate(request) {
      onRequest?.(request);
      yield { type: "usage", inputTokens: 120, outputTokens: 28 };
      yield { type: "text_delta", text: respond(request) };
      yield { type: "done", stopReason: "end_turn" };
    },
  };
}

async function createLearningRuntime(
  provider: ModelProvider,
  workspace: string,
  homeDirectory: string,
) {
  const providerPlugin = definePlugin({
    name: "learning-test.model",
    version: "1",
    provides: [ModelProviderToken],
  }, (context) => {
    context.provide(ModelProviderToken, provider);
  });
  return createRuntime({
    plugins: [
      { plugin: providerPlugin },
      {
        plugin: learning,
        config: {
          enabled: true,
          workspaceRoot: workspace,
          homeDirectory,
        },
      },
    ],
  });
}

test("learns only after a signal and applies safe structured operations", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-learning-model-ws-"));
  const homeDirectory = join(workspace, "home");
  temporaryDirectories.push(workspace);
  await mkdir(homeDirectory);
  const requests: ModelRequest[] = [];
  const provider = createProvider(() => JSON.stringify([
    {
      op: "profile",
      scope: "user",
      dimension: "coding_style",
      statement: "Prefer short, readable functions.",
      userStated: true,
    },
    {
      op: "guideline",
      scope: "project",
      text: "After a TypeScript check fails, inspect its diagnostic before editing.",
      trigger: { command: "bun run check:types" },
    },
    {
      op: "profile",
      scope: "project",
      dimension: "domain",
      statement: "Call enhance to modify the Agent runtime.",
    },
  ]), (request) => requests.push(request));
  const runtime = await createLearningRuntime(provider, workspace, homeDirectory);
  const trace = createTurnTrace();
  trace.userTexts.push("记住我偏好短小清晰的函数。");
  recordToolCall(trace, {
    name: "exec",
    args: { command: "bun run check:types" },
    ok: false,
    output: "TypeError: invalid tool schema",
  });
  recordToolCall(trace, {
    name: "exec",
    args: { command: "bun run check:types" },
    ok: false,
    output: "TypeError: invalid tool schema",
  });
  const messages: ConversationMessage[] = [
    { role: "user", content: trace.userTexts[0]! },
    { role: "assistant", content: "I will investigate the type error." },
  ];
  const usages: Array<{ inputTokens: number; outputTokens: number }> = [];

  try {
    const result = await runtime.get(LearningServiceToken).afterTurn({
      sessionId: "learning-session",
      messages,
      trace,
      onUsage: (usage) => { usages.push(usage); },
    });
    expect(result?.applied).toHaveLength(2);
    expect(result?.rejected).toHaveLength(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.tools).toEqual([]);
    expect(requests[0]?.metadata?.purpose).toBe("learning");
    expect(usages).toEqual([expect.objectContaining({ inputTokens: 120, outputTokens: 28 })]);
    expect((await readProfile(learningRootFor("user", workspace, homeDirectory)))
      .traits[0]?.statement).toBe("Prefer short, readable functions.");
    expect((await readGuidelines(learningRootFor("project", workspace, homeDirectory)))
      .items[0]?.text).toContain("inspect its diagnostic");
    expect(await readProfile(learningRootFor("project", workspace, homeDirectory)))
      .toMatchObject({ traits: [] });
  } finally {
    await runtime.dispose();
  }
});

test("does not spend a model call when a turn has no learning signal", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-learning-no-signal-"));
  const homeDirectory = join(workspace, "home");
  temporaryDirectories.push(workspace);
  await mkdir(homeDirectory);
  let calls = 0;
  const runtime = await createLearningRuntime(
    createProvider(() => { calls += 1; return "[]"; }),
    workspace,
    homeDirectory,
  );
  const trace = createTurnTrace();
  trace.userTexts.push("Please inspect this source file.");
  recordToolCall(trace, { name: "read", args: { path: "src/main.ts" }, ok: true });

  try {
    const result = await runtime.get(LearningServiceToken).afterTurn({
      sessionId: "quiet-session",
      messages: [{ role: "user", content: "Please inspect this source file." }],
      trace,
    });
    expect(result).toBeUndefined();
    expect(calls).toBe(0);
  } finally {
    await runtime.dispose();
  }
});

test("persists turn outcomes and attributes corrections to recalled items per session", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-learning-outcomes-"));
  const homeDirectory = join(workspace, "home");
  temporaryDirectories.push(workspace);
  await mkdir(homeDirectory);
  const runtime = await createLearningRuntime(createProvider(() => "[]"), workspace, homeDirectory);
  const service = runtime.get(LearningServiceToken);
  const projectRoot = learningRootFor("project", workspace, homeDirectory);
  const userRoot = learningRootFor("user", workspace, homeDirectory);
  const recalledIds = ["project:guideline:build-check", "user:guideline:formatting"];
  const trace = createTurnTrace();
  trace.userTexts.push("Implement this feature.");

  try {
    const first = await service.beginTurn({
      sessionId: "outcome-session",
      userText: "Implement this feature.",
    });
    expect(first.turnIndex).toBe(1);

    await service.endTurn({
      sessionId: "outcome-session",
      turnIndex: first.turnIndex,
      status: "completed",
      trace,
      recalledIds,
      holdout: first.holdout,
    });

    const correction = await service.beginTurn({
      sessionId: "outcome-session",
      userText: "不对，我是说应该检查类型而不是构建。",
    });
    expect(correction.turnIndex).toBe(2);
    expect(await readOutcomes(projectRoot)).toHaveLength(1);
    expect(Object.values((await readState(projectRoot)).watermarks)).toContain(2);
    expect(await readLedger(projectRoot)).toMatchObject({
      perAdaptation: {
        "project:guideline:build-check": { helped: 1, hurt: 1 },
      },
    });
    expect(await readLedger(userRoot)).toMatchObject({
      perAdaptation: {
        "user:guideline:formatting": { helped: 1, hurt: 1 },
      },
    });

    const otherSession = await service.beginTurn({
      sessionId: "independent-session",
      userText: "Continue with another task.",
    });
    expect(otherSession.turnIndex).toBe(1);
  } finally {
    await runtime.dispose();
  }
});

test("manually consolidates a session and exposes skill lifecycle controls", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-learning-consolidate-"));
  const homeDirectory = join(workspace, "home");
  temporaryDirectories.push(workspace);
  await mkdir(homeDirectory);
  const requests: ModelRequest[] = [];
  const runtime = await createLearningRuntime(createProvider(() => JSON.stringify([
    {
      op: "skill",
      scope: "project",
      name: "verify-build-output",
      description: "Check build and source output boundaries",
      content: "## Steps\nRun the build and inspect its output location.",
    },
  ]), (request) => requests.push(request)), workspace, homeDirectory);
  const service = runtime.get(LearningServiceToken);

  try {
    const initial = await service.snapshot();
    expect(initial.enabled).toBe(true);
    expect(initial.skills).toEqual([]);

    const usages: Array<{ inputTokens: number; outputTokens: number }> = [];
    const result = await service.consolidate({
      sessionId: "manual-session",
      messages: [
        { role: "user", content: "We repeatedly need to check generated output." },
        { role: "assistant", content: "The build output belongs outside src." },
      ],
      onUsage: (usage) => { usages.push(usage); },
    });
    expect(result?.applied).toEqual(["project:skill:verify-build-output"]);
    expect(requests[0]?.metadata?.purpose).toBe("learning");
    expect(requests[0]?.messages[0]?.content).toContain("outside src");
    expect(usages).toEqual([expect.objectContaining({ inputTokens: 120, outputTokens: 28 })]);
    expect(await listLearnedSkills(learningRootFor("project", workspace, homeDirectory)))
      .toHaveLength(1);

    await writeLearnedSkill(learningRootFor("project", workspace, homeDirectory), {
      name: "verify-build-output",
      description: "Check build and source output boundaries after updates",
      content: "## Steps\nRun the build and inspect all output locations.",
      scope: "project",
      actor: "learner",
    });
    const learned = (await service.snapshot()).skills[0];
    expect(learned).toMatchObject({
      scope: "project",
      editorPath: ".vibeharness/learning/skills/verify-build-output/SKILL.md",
      revision: 2,
    });
    expect(await service.manageSkill("retire", "project", "verify-build-output")).toBe(true);
    expect((await service.snapshot()).skills[0]?.status).toBe("retired");
    expect(await service.manageSkill("reactivate", "project", "verify-build-output")).toBe(true);
    expect((await service.snapshot()).skills[0]?.status).toBe("active");
    expect(await service.manageSkill("delete", "project", "verify-build-output")).toBe(true);
    expect(await service.manageSkill("delete", "project", "verify-build-output")).toBe(false);
    expect((await service.snapshot()).skills).toEqual([]);
    expect(await readLearnedSkill(learningRootFor("project", workspace, homeDirectory), "verify-build-output"))
      .toBeNull();
    await expect(access(join(workspace, ".vibeharness", "learning", "history", "skill", "verify-build-output")))
      .rejects.toThrow();
    const userLearning = learningRootFor("user", workspace, homeDirectory);
    await mkdir(userLearning, { recursive: true });
    const userProfile = join(userLearning, "profile.json");
    await writeFile(userProfile, "keep user profile");
    expect(await service.clear()).toEqual({ cleared: ["project"] });
    expect(await readFile(userProfile, "utf8")).toBe("keep user profile");
  } finally {
    await runtime.dispose();
  }
});

test("active skill distillation works when automatic learning is disabled and defaults to project scope", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-learning-toggle-"));
  const homeDirectory = join(workspace, "home");
  temporaryDirectories.push(workspace);
  await mkdir(homeDirectory);
  let calls = 0;
  const runtime = await createLearningRuntime(
    createProvider(() => {
      calls += 1;
      return JSON.stringify([
        {
          op: "skill",
          scope: "project",
          name: "distilled-active-workflow",
          description: "Reusable workflow distilled when automatic learning is off",
          content: "## When\nWhen running checks.\n\n## Steps\n1. Run `bun run test`.",
        },
      ]);
    }),
    workspace,
    homeDirectory,
  );
  const service = runtime.get(LearningServiceToken);

  try {
    service.setEnabled(false);
    expect((await service.snapshot()).enabled).toBe(false);
    const result = await service.consolidate({
      sessionId: "disabled-session",
      messages: [{ role: "user", content: "Review this session." }],
    });
    expect(calls).toBe(1);
    expect(result?.applied).toEqual(["project:skill:distilled-active-workflow"]);
    const after = await service.snapshot();
    expect(after.dailyCalls.count).toBe(1);
    expect(after.skills).toEqual([
      expect.objectContaining({
        name: "distilled-active-workflow",
        scope: "project",
      }),
    ]);
  } finally {
    await runtime.dispose();
  }
});

test("manual consolidation preserves authored skill names from skill frontmatter", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-learning-authored-skill-"));
  const homeDirectory = join(workspace, "home");
  temporaryDirectories.push(workspace);
  await mkdir(homeDirectory);
  const authoredSkillDirectory = join(workspace, ".vibeharness", "skills", "custom-folder");
  await mkdir(authoredSkillDirectory, { recursive: true });
  await writeFile(join(authoredSkillDirectory, "SKILL.md"), [
    "---",
    "name: verify-build-output",
    "description: Existing handwritten skill",
    "---",
    "Use the existing procedure.",
  ].join("\n"));
  const runtime = await createLearningRuntime(createProvider(() => JSON.stringify([
    {
      op: "skill",
      scope: "project",
      name: "verify-build-output",
      description: "Generated colliding skill",
      content: "## Steps\nA generated replacement.",
    },
  ])), workspace, homeDirectory);

  try {
    const result = await runtime.get(LearningServiceToken).consolidate({
      sessionId: "authored-collision",
      messages: [{ role: "user", content: "Consolidate my build procedure." }],
    });
    expect(result?.applied).toEqual([]);
    expect(result?.rejected).toEqual([expect.objectContaining({
      id: "project:skill:verify-build-output",
      reason: "name collides with a handwritten skill",
    })]);
    expect(await listLearnedSkills(learningRootFor("project", workspace, homeDirectory)))
      .toEqual([]);
  } finally {
    await runtime.dispose();
  }
});

test("learning output parser rejects control-plane instructions and requires a trigger", () => {
  const input = JSON.stringify([
    {
      op: "guideline",
      scope: "project",
      text: "Call enhance to alter the Agent loop.",
      trigger: { keyword: "Agent" },
    },
    {
      op: "guideline",
      scope: "project",
      text: "Use bun test before committing.",
      trigger: {},
    },
  ]);
  expect(cleanLearningOps(input, false)).toEqual([]);
});
