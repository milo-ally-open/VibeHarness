import { expect, test } from "bun:test";
import {
  ModelProviderToken,
  createRuntime,
  definePlugin,
  type ModelEvent,
  type ModelRequest,
  type ModelRequestOptions,
} from "@vibeharness/sdk";
import {
  OpenAISubscriptionModelToken,
  type ChatGPTPlanModelProvider,
} from "./OpenAI/openAISubscription.js";
import { modelRouter } from "./router.js";

test("routes compaction replay identity to the selected provider model", async () => {
  const provider: ChatGPTPlanModelProvider = {
    id: "openai-chatgpt-plan",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: this.id };
    },
    async searchWeb() { return { sources: [] }; },
    getCompactionReplayIdentity(modelId) {
      return `${this.id}\u0000https://api.openai.com/v1/responses\u0000${modelId}`;
    },
    async compact() { return { messages: [] }; },
    async *generate(_request: ModelRequest, _options?: ModelRequestOptions): AsyncIterable<ModelEvent> {
      yield { type: "done" };
    },
    async getProfile() { return undefined; },
    async supportsWebSearch() { return false; },
    async signIn() { throw new Error("Not used in this test."); },
    async signOut() {},
  };
  const providerPlugin = definePlugin({
    name: "router-replay-test.openai",
    version: "1",
    provides: [OpenAISubscriptionModelToken],
  }, (context) => {
    context.provide(OpenAISubscriptionModelToken, provider);
  });
  const runtime = await createRuntime({
    plugins: [{ plugin: providerPlugin }, { plugin: modelRouter }],
  });

  try {
    expect(await runtime.get(ModelProviderToken)
      .getCompactionReplayIdentity?.("openai/gpt-test"))
      .toBe("openai-chatgpt-plan\u0000https://api.openai.com/v1/responses\u0000gpt-test");
  } finally {
    await runtime.dispose();
  }
});
