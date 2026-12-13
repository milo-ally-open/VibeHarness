import { expect, it } from "bun:test";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
  definePlugin,
} from "@vibeharness/sdk";
import {
  askUser,
  AskUserInteractionToken,
  normalizeAskQuestions,
  type AskUserRequest,
} from "./askUserTool.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";

it("normalizes labels and descriptions without exposing object values", async () => {
  const requests: AskUserRequest[] = [];
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "ask-user-test.catalog", version: "1" }) },
      {
        plugin: definePlugin({
          name: "ask-user-test.host",
          version: "1",
          provides: [AskUserInteractionToken],
        }, (context) => {
          context.provide(AskUserInteractionToken, {
            async request(input) {
              requests.push(input);
              return ["Minimal"];
            },
          });
        }),
      },
      { plugin: askUser },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const result = await runtime.get(ToolCatalogToken).execute("ask_user", {
      callId: "ask-call-1",
      questions: [{
        question: "Which approach?",
        options: [
          { label: "Minimal", description: "Keep only the required behavior." },
          { text: "Complete" },
        ],
      }],
    }, { runId: "run-1", sessionId: "session-1" });

    expect(requests[0]).toMatchObject({
      callId: "ask-call-1",
      runId: "run-1",
      sessionId: "session-1",
      questions: [{
        question: "Which approach?",
        options: ["Minimal", "Complete"],
        descriptions: ["Keep only the required behavior.", ""],
      }],
    });
    expect(result.content).toBe("1. Which approach?\n   → Minimal");
    expect(result.content).not.toContain("[object Object]");

    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "ask_user",
      change: { operation: "set_max_questions", value: 1 },
    }, { runId: "ask-enhance", sessionId: "session-1" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "ask_user" }, {
      runId: "ask-spec",
      sessionId: "session-1",
    }, "meta");
    await catalog.execute("ask_user", {
      callId: "ask-call-2",
      questions: [
        { question: "First?" },
        { question: "Second?" },
      ],
    }, { runId: "run-2", sessionId: "session-1" });

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxQuestions: 1 },
    });
    expect(requests[1]?.questions.map((item) => item.question)).toEqual(["First?"]);
  } finally {
    await runtime.dispose();
  }
});

it("supports the legacy single-question input", async () => {
  const questions: string[] = [];
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "ask-user-legacy.catalog", version: "1" }) },
      {
        plugin: definePlugin({
          name: "ask-user-legacy.host",
          version: "1",
          provides: [AskUserInteractionToken],
        }, (context) => {
          context.provide(AskUserInteractionToken, {
            async request(input) {
              questions.push(...input.questions.map((item) => item.question));
              return [];
            },
          });
        }),
      },
      { plugin: askUser },
    ],
  });

  try {
    const result = await runtime.get(ToolCatalogToken).execute("ask_user", {
      callId: "ask-call-2",
      question: "Continue?",
      options: ["Yes", "No"],
    }, { runId: "run-2", sessionId: "session-2" });

    expect(questions).toEqual(["Continue?"]);
    expect(result.content).toBe("1. Continue?\n   → （未回答）");
  } finally {
    await runtime.dispose();
  }
});

it("bounds question and option counts", () => {
  const questions = normalizeAskQuestions({
    questions: Array.from({ length: 6 }, (_, index) => ({
      question: `Question ${index + 1}`,
      options: ["A", "B", "C", "D", "E"],
    })),
  });
  expect(questions).toHaveLength(4);
  expect(questions[0]?.options).toEqual(["A", "B", "C", "D"]);
});
