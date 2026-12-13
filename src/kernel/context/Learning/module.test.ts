import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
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
import { learningRootFor, readGuidelines, readProfile } from "./store.js";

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
