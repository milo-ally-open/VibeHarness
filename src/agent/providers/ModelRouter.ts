import {
  definePlugin,
  ModelProviderToken,
  type ModelEvent,
  type ModelInfo,
  type ModelProvider,
  type ModelRequest,
  type ModelRequestOptions,
} from "@vibeharness/sdk";
import { DeepSeekModelToken } from "./DeepSeek.js";
import { OpenAISubscriptionModelToken } from "./OpenAISubscription.js";

type ProviderName = "deepseek" | "openai";

interface RoutedProvider {
  readonly name: ProviderName;
  readonly provider: ModelProvider;
}

function parseSelection(model: string): { readonly provider: ProviderName; readonly model: string } | undefined {
  const match = /^(deepseek|openai)\/(.+)$/.exec(model);
  if (!match) return undefined;
  return { provider: match[1] as ProviderName, model: match[2]! };
}

class ModelRouter implements ModelProvider {
  readonly id = "vibeharness.model-router";
  readonly #providers: ReadonlyMap<ProviderName, ModelProvider>;
  readonly #defaultProvider: ProviderName;

  constructor(providers: readonly RoutedProvider[], defaultProvider: ProviderName) {
    this.#providers = new Map(providers.map(({ name, provider }) => [name, provider]));
    this.#defaultProvider = defaultProvider;
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    const catalogs = await Promise.all([...this.#providers].map(async ([providerName, provider]) => {
      try {
        const models = await provider.listModels();
        return models.map((model) => ({
          ...model,
          id: `${providerName}/${model.id}`,
          provider: providerName,
        }));
      } catch {
        // A signed-out subscription provider should not hide models from another configured provider.
        return [];
      }
    }));
    return catalogs.flat();
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    const selection = parseSelection(modelId);
    const providerName = selection?.provider ?? this.#defaultProvider;
    const provider = this.#requireProvider(providerName);
    const model = selection?.model ?? modelId;
    const resolved = await provider.resolveModel(model);
    return { ...resolved, id: `${providerName}/${resolved.id}`, provider: providerName };
  }

  async *generate(request: ModelRequest, options?: ModelRequestOptions): AsyncIterable<ModelEvent> {
    const selection = request.model === undefined ? undefined : parseSelection(request.model);
    const providerName = selection?.provider ?? this.#defaultProvider;
    const provider = this.#requireProvider(providerName);
    const model = selection?.model ?? request.model;
    const routedRequest = {
      ...request,
      ...(model === undefined ? {} : { model }),
    };
    yield* provider.generate(routedRequest, options);
  }

  #requireProvider(name: ProviderName): ModelProvider {
    const provider = this.#providers.get(name);
    if (!provider) {
      throw new Error(`Model provider '${name}' is not configured. Check the harness provider plugins.`);
    }
    return provider;
  }
}

export const modelRouter = definePlugin({
  name: "@vibeharness/agent.model-router",
  version: "0.1.0",
  optionalInject: [DeepSeekModelToken, OpenAISubscriptionModelToken],
  provides: [ModelProviderToken],
}, (context) => {
  const providers: RoutedProvider[] = [];
  if (context.has(DeepSeekModelToken)) {
    providers.push({ name: "deepseek", provider: context.get(DeepSeekModelToken) });
  }
  if (context.has(OpenAISubscriptionModelToken)) {
    providers.push({ name: "openai", provider: context.get(OpenAISubscriptionModelToken) });
  }
  const configuredDefault = process.env.VIBEHARNESS_DEFAULT_PROVIDER;
  const defaultProvider = configuredDefault === "openai" ? "openai" : "deepseek";
  context.provide(ModelProviderToken, new ModelRouter(providers, defaultProvider));
});
