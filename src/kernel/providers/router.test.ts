import { expect, test } from "bun:test";
import {
  ModelFallbackPolicyToken,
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
import {
  DeepSeekModelToken,
  type DeepSeekModelProvider,
} from "./DeepSeek/deepSeek.js";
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
    async setApiKey() { throw new Error("Not used in this test."); },
    async clearApiKey() { throw new Error("Not used in this test."); },
    async supportsWebSearch() { return false; },
    async signIn() { throw new Error("Not used in this test."); },
    async signOut() {},
    async updateReasoningSettings() { throw new Error("Not used in this test."); },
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

test("fallback candidates respect provider order and model capabilities", async () => {
  const openAi: ChatGPTPlanModelProvider = {
    id: "openai-subscription",
    async listModels() {
      return [{
        id: "gpt-main",
        displayName: "GPT Main",
        provider: "openai",
        contextWindow: 128_000,
        maxOutputTokens: 8_192,
        supportsTools: true,
        vision: true,
      }];
    },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: modelId,
        provider: "openai",
        contextWindow: 128_000,
        maxOutputTokens: 8_192,
        supportsTools: true,
        vision: true,
      };
    },
    async *generate() { yield { type: "done" }; },
    async compact() { return { messages: [] }; },
    async getProfile() { return undefined; },
    async setApiKey() { throw new Error("Not used in this test."); },
    async clearApiKey() { throw new Error("Not used in this test."); },
    async supportsWebSearch() { return true; },
    async searchWeb() { return { sources: [] }; },
    async signIn() { throw new Error("Not used in this test."); },
    async signOut() {},
    async updateReasoningSettings() { throw new Error("Not used in this test."); },
  };
  const deepSeek: DeepSeekModelProvider = {
    id: "deepseek-messages",
    model: "deepseek-flash",
    async listModels() {
      return [{
        id: this.model,
        displayName: this.model,
        provider: "deepseek",
        contextWindow: 128_000,
        maxOutputTokens: 8_192,
        supportsTools: true,
        vision: false,
      }];
    },
    async resolveModel(modelId) {
      return { id: modelId, displayName: modelId, provider: "deepseek", contextWindow: 128_000, maxOutputTokens: 8_192, supportsTools: true, vision: false };
    },
    async getProfile() { return { connected: false, authMode: "none", hasApiKey: false, supportsOAuth: false }; },
    async setApiKey() { return { connected: true, authMode: "api_key", hasApiKey: true, supportsOAuth: false }; },
    async clearApiKey() { return { connected: false, authMode: "none", hasApiKey: false, supportsOAuth: false }; },
    async updateReasoningSettings() { return { connected: false, authMode: "none", hasApiKey: false, supportsOAuth: false }; },
    supportsWebSearch() { return true; },
    async searchWeb() { return { sources: [] }; },
    async *generate() { yield { type: "done" }; },
  };
  const previousFallback = process.env.VIBEHARNESS_PROVIDER_FALLBACK;
  process.env.VIBEHARNESS_PROVIDER_FALLBACK = "true";
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "router-fallback-test.deepseek",
          version: "1",
          provides: [DeepSeekModelToken],
        }, (context) => {
          context.provide(DeepSeekModelToken, deepSeek);
        }),
      },
      {
        plugin: definePlugin({
          name: "router-fallback-test.openai",
          version: "1",
          provides: [OpenAISubscriptionModelToken],
        }, (context) => {
          context.provide(OpenAISubscriptionModelToken, openAi);
        }),
      },
      { plugin: modelRouter },
    ],
  });

  try {
    const policy = runtime.get(ModelFallbackPolicyToken);
    expect(policy.enabled()).toBe(true);
    const candidates = await policy.candidates({
      currentModel: "openai/gpt-main",
      triedModels: ["openai/gpt-main"],
      request: {
        model: "openai/gpt-main",
        messages: [],
        tools: [{ name: "read", description: "Read", jsonSchema: {} }],
      },
    });
    expect(candidates).toEqual([{ model: "deepseek/deepseek-flash", provider: "deepseek" }]);

    const visionCandidates = await policy.candidates({
      currentModel: "openai/gpt-main",
      triedModels: ["openai/gpt-main"],
      request: {
        model: "openai/gpt-main",
        messages: [{ role: "user", content: "inspect", images: [{ mimeType: "image/png", data: "AA==" }] }],
      },
    });
    expect(visionCandidates).toEqual([]);
  } finally {
    await runtime.dispose();
    if (previousFallback === undefined) delete process.env.VIBEHARNESS_PROVIDER_FALLBACK;
    else process.env.VIBEHARNESS_PROVIDER_FALLBACK = previousFallback;
  }
});
