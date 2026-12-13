import { expect, it } from "bun:test";
import {
  ModelProviderToken,
  SessionStoreToken,
  createContextWindow,
  createRuntime,
  createSessionStore,
  createToolCatalog,
  definePlugin,
  type ModelProvider,
} from "@vibeharness/sdk";
import { askUser, askUserInteractionPlugin, type AskUserRequest } from "../../tools/AskUserTool/askUserTool.js";
import { reactLoop } from "./react.js";

it("injects the call id privately, suspends for answers, and resumes the model loop", async () => {
  const requests: Array<{ tools?: readonly { name: string; jsonSchema: Record<string, unknown> }[] }> = [];
  let answerRequest: AskUserRequest | undefined;
  let modelCalls = 0;
  const model: ModelProvider = {
    id: "ask-user-loop-test-model",
    async listModels() {
      return [{
        id: "test-model",
        displayName: "Test model",
        provider: this.id,
        supportsTools: true,
      }];
    },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id, supportsTools: true };
    },
    async *generate(request) {
      requests.push(request as typeof requests[number]);
      modelCalls += 1;
      if (modelCalls === 1) {
        yield {
          type: "tool_call",
          id: "ask-call-1",
          name: "ask_user",
          arguments: {
            questions: [{
              question: "Which implementation should I choose?",
              options: ["Minimal", "Complete"],
            }],
          },
        };
        yield { type: "done", stopReason: "tool_use" };
        return;
      }
      yield { type: "text_delta", text: "I will use the selected approach." };
      yield { type: "done", stopReason: "end_turn" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "ask-user-loop-test.catalog", version: "1" }) },
      { plugin: createSessionStore({ name: "ask-user-loop-test.sessions", version: "1" }) },
      {
        plugin: createContextWindow({ name: "ask-user-loop-test.context", version: "1" }),
        config: { maxMessages: 80 },
      },
      {
        plugin: definePlugin({
          name: "ask-user-loop-test.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => {
          context.provide(ModelProviderToken, model);
        }),
      },
      { plugin: askUser },
      {
        plugin: askUserInteractionPlugin(async (request) => {
          answerRequest = request;
          return ["Minimal"];
        }),
      },
      { plugin: reactLoop, config: {} },
    ],
  });

  try {
    const events = [];
    for await (const event of runtime.run({
      sessionId: "ask-user-loop-session",
      message: "Build the feature.",
    })) {
      events.push(event);
    }

    const modelSchema = requests[0]?.tools?.find((tool) => tool.name === "ask_user")?.jsonSchema;
    const session = await runtime.get(SessionStoreToken).getOrCreate("ask-user-loop-session");
    const result = session.messages.find((message) =>
      message.role === "tool" && message.toolCallId === "ask-call-1");

    expect(modelSchema?.properties).not.toHaveProperty("callId");
    expect(answerRequest).toMatchObject({
      callId: "ask-call-1",
      sessionId: "ask-user-loop-session",
      questions: [{ question: "Which implementation should I choose?" }],
    });
    expect(result).toMatchObject({
      role: "tool",
      name: "ask_user",
      toolCallId: "ask-call-1",
      content: "1. Which implementation should I choose?\n   → Minimal",
    });
    expect(modelCalls).toBe(2);
    expect(events.some((event) => event.type === "done")).toBe(true);
  } finally {
    await runtime.dispose();
  }
});
